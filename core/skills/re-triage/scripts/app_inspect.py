#!/usr/bin/env python3
# Copyright 2026 reverse-engineering skill contributors
# (https://github.com/EncidXVII/claude-reverse-engineering-skill). Licensed under the Apache
# License, Version 2.0; the full text is in docs/THIRD-PARTY-NOTICES.md of OptimizeAgentsForPc.
# Modified for OptimizeAgentsForPc, 2026-11-16: usage line runs under uv, notes name this repo's
# re-* skills, stdout is written as UTF-8 on Windows consoles.
"""Pull the platform facts that matter out of an app, automatically.

Point it at an APK, an IPA, an iOS/macOS .app folder, a Windows .exe/.dll, or a
game folder. It reads the platform's own metadata (no external tools) and prints
a compact summary:

  Android  package, version, SDK levels, permissions, exported components,
           deep links, debuggable/backup/cleartext flags (binary manifest)
  Apple    bundle id, version, URL schemes, ATS exceptions, privacy keys,
           entitlements, App Store encryption per architecture, frameworks
  Windows  product, company, version, signing-certificate names, privilege level
  Games    engine and version, scripting backend, where the game code lives
           (Unity Mono / IL2CPP, Unreal, Godot, GameMaker, Ren'Py, RPG Maker,
           Love2D, Cocos2d-x, Defold, Flutter)

Stdlib only (Python 3.8+). Reads bytes; never executes anything. Run with -I.

Usage: uv run --no-project python -I app_inspect.py <file-or-dir> [--json]

Exit code: 0 a report, 1 the report holds an "error" (printed in full), 2 a missing path or a special file.
"""
from __future__ import annotations

import argparse
import json
import mmap
import os
import plistlib
import re
import stat
import struct
import sys
import zipfile

# --------------------------------------------------------------------------
# Android binary XML (AXML)
# --------------------------------------------------------------------------
# Fallback names for attributes whose name string was stripped (resource IDs).
ANDROID_ATTR_IDS = {
    0x01010003: "name", 0x01010006: "permission", 0x0101000f: "debuggable",
    0x01010010: "exported", 0x01010027: "scheme", 0x01010028: "host",
    0x0101020c: "minSdkVersion", 0x0101021b: "versionCode", 0x0101021c: "versionName",
    0x01010270: "targetSdkVersion", 0x01010280: "allowBackup",
    0x010104ec: "usesCleartextTraffic", 0x01010527: "networkSecurityConfig",
}
COMPONENTS = ("activity", "activity-alias", "service", "receiver", "provider")
MAX_AXML_STRINGS = 500000
MAX_META_BYTES = 16 << 20          # manifests and Info.plist: real ones are kilobytes
MAX_EXE_BYTES = 256 << 20          # Mach-O inside an IPA: read at most this much, flag truncation


def _err(e):
    return "%s: %s" % (type(e).__name__, e)


def _read_member(z, name, limit, truncate=False):
    """Read a zip member without trusting it to be small. Returns (bytes or None, note or None)."""
    size = z.getinfo(name).file_size
    if size > limit and not truncate:
        return None, "%s is %d bytes (declared), over the %d-byte limit; not read" % (name, size, limit)
    with z.open(name) as f:
        data = f.read(limit)
    if size > limit:
        return data, "%s is %d bytes; only the first %d were read" % (name, size, limit)
    return data, None


def _map_file(f):
    """Map an open file read-only (no full read into memory); empty files give b""."""
    try:
        return mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
    except ValueError:                                     # empty file
        return b""


def _regular_in_tree(paths, root, skipped):
    """Keep regular files; drop FIFOs/devices/sockets and symlinks that leave root (counted in skipped)."""
    real_root = os.path.realpath(root)
    out = []
    for p in paths:
        try:
            st = os.lstat(p)
            if stat.S_ISLNK(st.st_mode):
                rp = os.path.realpath(p)
                if os.path.commonpath([real_root, rp]) != real_root:
                    skipped["skipped_symlink_out_of_tree"] = skipped.get("skipped_symlink_out_of_tree", 0) + 1
                    continue
                st = os.stat(p)
        except (OSError, ValueError):
            skipped["skipped_special"] = skipped.get("skipped_special", 0) + 1
            continue
        if not stat.S_ISREG(st.st_mode):
            skipped["skipped_special"] = skipped.get("skipped_special", 0) + 1
            continue
        out.append(p)
    return out


def _axml_str(data, offsets, base, i, utf8, limit):
    """Decode string i of a pool, at most `limit` characters long."""
    off = base + struct.unpack_from("<I", data, offsets + i * 4)[0]
    if utf8:
        off += 2 if data[off] & 0x80 else 1               # skip UTF-16 length
        n = data[off]
        if n & 0x80:
            n, off = ((n & 0x7F) << 8) | data[off + 1], off + 2
        else:
            off += 1
        return data[off:off + min(n, limit)].decode("utf-8", "replace")
    n = struct.unpack_from("<H", data, off)[0]
    off += 2
    if n & 0x8000:
        n, off = ((n & 0x7FFF) << 16) | struct.unpack_from("<H", data, off)[0], off + 2
    return data[off:off + min(n, limit) * 2].decode("utf-16-le", "replace")


def parse_axml(data):
    """Yield ("start", tag, attrs) and ("end", tag, None) events."""
    if len(data) < 8 or struct.unpack_from("<H", data, 0)[0] != 0x0003:
        raise ValueError("not Android binary XML")
    pos = struct.unpack_from("<H", data, 2)[0]
    strings, resmap = [], []
    # Decoded characters across ALL string pools: a real manifest decodes to at most
    # len(data) characters, so overlapping or self-referencing strings (or many tiny
    # pools) cannot blow up memory. Each string is cut to what is left of the budget.
    budget = 2 * len(data) + 4096
    while pos + 8 <= len(data):
        ctype, hsize, csize = struct.unpack_from("<HHI", data, pos)
        if csize < 8:
            break
        # Header counts are attacker-controlled: clamp them to the bytes the chunk really has.
        body = max(0, min(csize, len(data) - pos) - hsize)
        if ctype == 0x0001:                                # string pool
            count, _styles, flags, sstart = struct.unpack_from("<IIII", data, pos + 8)
            count = min(count, body // 4, MAX_AXML_STRINGS - len(strings))   # total, not per pool
            for i in range(count):
                try:
                    s = _axml_str(data, pos + hsize, pos + sstart, i, bool(flags & 0x100), budget) if budget > 0 else ""
                except (struct.error, IndexError):
                    s = ""
                budget -= len(s)
                strings.append(s)
        elif ctype == 0x0180:                              # resource id map
            resmap = list(struct.unpack_from("<%dI" % (body // 4), data, pos + hsize))
        elif ctype == 0x0102:                              # start element
            ext = pos + hsize
            _ns, name_i, astart, asize, acount = struct.unpack_from("<IIHHH", data, ext)
            avail = body - astart
            acount = min(acount, max(0, avail) // asize) if asize else min(acount, 1)
            attrs = {}
            for a in range(acount):
                _ans, ai, raw, _sz, _r0, dtype, d = struct.unpack_from("<IIIHBBI", data, ext + astart + a * asize)
                key = strings[ai] if ai < len(strings) and strings[ai] else \
                    ANDROID_ATTR_IDS.get(resmap[ai] if ai < len(resmap) else 0, "attr%d" % ai)
                if raw != 0xFFFFFFFF and raw < len(strings):
                    val = strings[raw]
                elif dtype == 0x03 and d < len(strings):
                    val = strings[d]
                elif dtype == 0x12:
                    val = d != 0
                elif dtype in (0x10, 0x11):
                    val = d - (1 << 32) if d >= 1 << 31 else d
                elif dtype == 0x01:
                    val = "@0x%08x" % d
                else:
                    val = d
                attrs[key] = val
            yield "start", (strings[name_i] if name_i < len(strings) else "?"), attrs
        elif ctype == 0x0103:                              # end element
            name_i = struct.unpack_from("<I", data, pos + hsize + 4)[0]
            yield "end", (strings[name_i] if name_i < len(strings) else "?"), None
        pos += csize


def inspect_apk(path):
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if "AndroidManifest.xml" not in names:
            return {"platform": "android", "error": "no AndroidManifest.xml (an .aab stores it as protobuf; "
                                                    "convert with bundletool build-apks first)"}
        manifest, too_big = _read_member(z, "AndroidManifest.xml", MAX_META_BYTES)
    r = {"platform": "android", "permissions": [], "exported": [], "deep_links": [], "app": {}}
    if too_big:
        r["manifest_error"] = too_big
        manifest = b""
    comp, filt = None, None
    try:
        for ev, tag, a in parse_axml(manifest) if manifest else ():
            if ev == "end":
                if tag == "intent-filter" and filt is not None and comp is not None:
                    for s in sorted(filt["schemes"]) or []:
                        for h in sorted(filt["hosts"]) or [""]:
                            r["deep_links"].append({"url": "%s://%s" % (s, h), "component": comp["name"]})
                    filt = None
                elif tag in COMPONENTS:
                    comp = None
                continue
            if tag == "manifest":
                r.update(package=a.get("package"), version=a.get("versionName"), version_code=a.get("versionCode"))
            elif tag == "uses-sdk":
                r.update(min_sdk=a.get("minSdkVersion"), target_sdk=a.get("targetSdkVersion"))
            elif tag.startswith("uses-permission"):
                r["permissions"].append(a.get("name"))
            elif tag == "application":
                r["app"] = {k: a[k] for k in ("name", "debuggable", "allowBackup", "usesCleartextTraffic",
                                              "networkSecurityConfig") if k in a}
            elif tag in COMPONENTS:
                name = str(a.get("name") or "?")
                if name.startswith(".") and r.get("package"):
                    name = r["package"] + name
                comp = {"type": tag, "name": name, "exported": a.get("exported"),
                        "permission": a.get("permission"), "filters": 0, "launcher": False}
                r.setdefault("_components", []).append(comp)
            elif tag == "intent-filter" and comp is not None:
                comp["filters"] += 1
                filt = {"schemes": set(), "hosts": set()}
            elif tag == "category" and comp is not None and a.get("name") == "android.intent.category.LAUNCHER":
                comp["launcher"] = True
            elif tag == "data" and filt is not None:
                if a.get("scheme"):
                    filt["schemes"].add(str(a["scheme"]))
                if a.get("host"):
                    filt["hosts"].add(str(a["host"]))
    except (ValueError, struct.error, IndexError, TypeError, AttributeError) as e:
        r["error"] = "manifest parse failed: %s" % e
    for c in r.pop("_components", []):
        if c["launcher"]:
            r["launcher"] = c["name"]
        exported = c["exported"]
        if exported is None and c["filters"]:
            exported = "implicit (intent-filter; only on targetSdk < 31)"
        if exported:
            r["exported"].append({"type": c["type"], "name": c["name"], "exported": exported,
                                  "permission": c["permission"]})
    r["dex_files"] = sum(1 for n in names if re.match(r"classes\d*\.dex$", n))
    r["native_abis"] = sorted({n.split("/")[1] for n in names if n.startswith("lib/") and n.count("/") >= 2})
    return r


# --------------------------------------------------------------------------
# Apple: Info.plist, Mach-O encryption + entitlements
# --------------------------------------------------------------------------
CPU = {7: "i386", 0x01000007: "x86_64", 12: "arm", 0x0100000C: "arm64", 0x0200000C: "arm64_32"}
ARM_SUB = {5: "armv4t", 6: "armv6", 7: "armv5", 9: "armv7", 11: "armv7s", 12: "armv7k", 14: "armv6m",
           15: "armv7m", 16: "armv7em"}
ENT_KEYS = ("application-identifier", "com.apple.developer.team-identifier", "get-task-allow",
            "keychain-access-groups", "com.apple.security.application-groups",
            "com.apple.developer.associated-domains", "aps-environment",
            "com.apple.security.app-sandbox", "com.apple.security.network.client")


def arch_name(cpu, sub):
    """lipo-style architecture name (arm64e, x86_64h, armv7s, ...) from cputype + cpusubtype."""
    sub &= 0x00FFFFFF                                      # drop capability bits (arm64e sets 0x80000000)
    if cpu == 0x0100000C:
        return {1: "arm64v8", 2: "arm64e"}.get(sub, "arm64")
    if cpu == 0x01000007:
        return "x86_64h" if sub == 8 else "x86_64"
    if cpu == 12:
        return ARM_SUB.get(sub, "arm")
    return CPU.get(cpu, hex(cpu))


def _entitlements(blob):
    if len(blob) < 12 or struct.unpack_from(">I", blob, 0)[0] != 0xFADE0CC0:
        return None
    for i in range(min(struct.unpack_from(">I", blob, 8)[0], 64, (len(blob) - 12) // 8)):
        _t, off = struct.unpack_from(">II", blob, 12 + i * 8)
        if off + 8 <= len(blob) and struct.unpack_from(">I", blob, off)[0] == 0xFADE7171:
            try:
                ents = plistlib.loads(blob[off + 8:off + struct.unpack_from(">I", blob, off + 4)[0]])
            except Exception:
                return None
            if not isinstance(ents, dict):
                return None
            return {k: ents[k] if isinstance(ents[k], (bool, int)) else str(ents[k]) for k in ENT_KEYS if k in ents}
    return None


def _thin(data):
    m = bytes(data[:4])
    fmt = {b"\xcf\xfa\xed\xfe": ("<", 32), b"\xce\xfa\xed\xfe": ("<", 28),
           b"\xfe\xed\xfa\xcf": (">", 32), b"\xfe\xed\xfa\xce": (">", 28)}.get(m)
    if not fmt:
        return []
    e, off = fmt
    if len(data) < off:
        return [{"arch": None, "error": "Mach-O header truncated"}]
    cpu, sub, _ft, ncmds = struct.unpack_from(e + "IIII", data, 4)
    s = {"arch": arch_name(cpu, sub), "encrypted": None, "entitlements": None}
    try:
        for _ in range(min(ncmds, 4096)):
            if off + 8 > len(data):
                break
            cmd, size = struct.unpack_from(e + "II", data, off)
            if cmd in (0x21, 0x2C):                        # LC_ENCRYPTION_INFO(_64)
                s["encrypted"] = struct.unpack_from(e + "I", data, off + 16)[0] != 0
            elif cmd == 0x1D:                              # LC_CODE_SIGNATURE
                doff, dsize = struct.unpack_from(e + "II", data, off + 8)
                try:
                    s["entitlements"] = _entitlements(bytes(data[doff:doff + min(dsize, MAX_META_BYTES)]))
                except Exception as ex:
                    s["entitlements_error"] = _err(ex)
            if size < 8:
                break
            off += size
    except Exception as ex:
        s["load_commands_error"] = _err(ex)
    return [s]


def macho_slices(data):
    m = bytes(data[:4])
    fat64 = m == b"\xca\xfe\xba\xbf"
    if fat64 or (m == b"\xca\xfe\xba\xbe" and len(data) >= 8 and struct.unpack_from(">I", data, 4)[0] < 45):
        fmt, stride = (">IIQQI", 32) if fat64 else (">IIIII", 20)
        out = []
        window = memoryview(data)                          # a slice of the window copies nothing: only the load commands are read
        try:
            for i in range(min(struct.unpack_from(">I", data, 4)[0], 16)):
                try:
                    cpu, sub, off, size, _al = struct.unpack_from(fmt, data, 8 + i * stride)
                    sl = _thin(window[off:off + size]) or [{"arch": arch_name(cpu, sub), "error": "no Mach-O at slice offset"}]
                except Exception as ex:
                    sl = [{"arch": None, "error": _err(ex)}]
                out.extend(sl)
        finally:
            window.release()
        return out
    return _thin(data)


def _plist_dict(pb):
    pl = plistlib.loads(pb)
    if not isinstance(pl, dict):
        raise ValueError("Info.plist root is %s, not a dictionary" % type(pl).__name__)
    return pl


def _url_schemes(pl):
    types = pl.get("CFBundleURLTypes") or []
    return sorted({s for t in (types if isinstance(types, list) else []) if isinstance(t, dict)
                   for s in (t.get("CFBundleURLSchemes") if isinstance(t.get("CFBundleURLSchemes"), list) else [])
                   if isinstance(s, str)})


def apple_summary(plist_bytes, exe_bytes, frameworks, kind):
    pl = _plist_dict(plist_bytes)
    r = {
        "platform": kind,
        "bundle_id": pl.get("CFBundleIdentifier"),
        "name": pl.get("CFBundleDisplayName") or pl.get("CFBundleName"),
        "version": pl.get("CFBundleShortVersionString"), "build": pl.get("CFBundleVersion"),
        "min_os": pl.get("MinimumOSVersion") or pl.get("LSMinimumSystemVersion"),
        "executable": pl.get("CFBundleExecutable"),
    }

    def field(key, fn, default):
        # one malformed value (or truncated binary) costs only its own field, never the report
        try:
            r[key] = fn()
        except Exception as e:
            r[key] = default
            r[key + "_error"] = _err(e)

    ats = pl.get("NSAppTransportSecurity")
    ats = ats if isinstance(ats, dict) else {}
    exc = ats.get("NSExceptionDomains")
    field("url_schemes", lambda: _url_schemes(pl), [])
    field("ats_allows_arbitrary_loads", lambda: ats.get("NSAllowsArbitraryLoads"), None)
    field("ats_exception_domains", lambda: sorted(str(k) for k in (exc if isinstance(exc, dict) else {})), [])
    bg = pl.get("UIBackgroundModes")
    field("background_modes", lambda: [str(x) for x in bg] if isinstance(bg, list) else [], [])
    field("privacy_permissions", lambda: sorted(k for k in pl if isinstance(k, str) and k.startswith("NS")
                                                and k.endswith("UsageDescription")), [])
    field("frameworks", lambda: sorted(frameworks), [])
    field("slices", lambda: macho_slices(exe_bytes) if exe_bytes else [], [])
    if any(s.get("encrypted") for s in r["slices"]):
        r["note"] = ("App Store encrypted: the code is not readable statically; the metadata here still is. "
                     "Analyze the developer's own unencrypted build; do not decrypt App Store builds.")
    return r


def _exe_name(pl):
    v = pl.get("CFBundleExecutable")
    return v if isinstance(v, str) and "/" not in v and v not in ("", ".", "..") else ""


def inspect_ipa(path):
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        plist = next((n for n in names if re.match(r"Payload/[^/]+\.app/Info\.plist$", n)), None)
        if not plist:
            return {"platform": "ios", "error": "no Payload/*.app/Info.plist"}
        app = plist[:-len("Info.plist")]
        pb, too_big = _read_member(z, plist, MAX_META_BYTES)
        if too_big:
            return {"platform": "ios", "error": too_big}
        exe = app + _exe_name(_plist_dict(pb))
        eb, truncated = _read_member(z, exe, MAX_EXE_BYTES, truncate=True) if exe != app and exe in names else (b"", None)
        fws = {n[len(app) + 11:].split("/")[0] for n in names if n.startswith(app + "Frameworks/") and ".framework/" in n}
    r = apple_summary(pb, eb, fws, "ios")
    if truncated:
        r["executable_truncated"] = truncated
    return r


def inspect_app_dir(root):
    mac = os.path.isfile(os.path.join(root, "Contents", "Info.plist"))
    base = os.path.join(root, "Contents") if mac else root
    with open(os.path.join(base, "Info.plist"), "rb") as f:
        pb = f.read(MAX_META_BYTES + 1)
    if len(pb) > MAX_META_BYTES:
        return {"platform": "macos" if mac else "ios", "error": "Info.plist over the %d-byte limit" % MAX_META_BYTES}
    exe_name = _exe_name(_plist_dict(pb))
    exe = os.path.join(base, "MacOS", exe_name) if mac else os.path.join(base, exe_name)
    fdir = os.path.join(base, "Frameworks")
    fws = [d for d in os.listdir(fdir) if d.endswith(".framework")] if os.path.isdir(fdir) else []
    if exe_name and os.path.isfile(exe):
        with open(exe, "rb") as f:
            eb = _map_file(f)
            try:
                return apple_summary(pb, eb, fws, "macos" if mac else "ios")
            finally:
                if isinstance(eb, mmap.mmap):
                    eb.close()
    return apple_summary(pb, b"", fws, "macos" if mac else "ios")


# --------------------------------------------------------------------------
# Windows PE: version resource, signing certificate names, manifest
# --------------------------------------------------------------------------
VS_KEYS = ("ProductName", "CompanyName", "FileDescription", "FileVersion", "ProductVersion",
           "OriginalFilename", "LegalCopyright")


VS_ROOT_KEY = "VS_VERSION_INFO".encode("utf-16-le") + b"\x00\x00"
VS_FIXED_INFO_BYTES = 0x34                                 # wValueLength of a real VS_VERSIONINFO
VS_FIXED_SIGNATURE = 0xFEEF04BD
MAX_VS_NODES = 256


def _align4(offset):
    return (offset + 3) & ~3


def _vs_node(data, pos, limit):
    """One node of a version resource: (key, value_start, value_length_field, type, children_start, end), or None."""
    if pos + 6 > limit:
        return None
    length, value_length, node_type = struct.unpack_from("<HHH", data, pos)
    end = min(pos + length, limit)
    if length < 8 or end <= pos + 6:
        return None
    key_end = pos + 6
    while key_end + 1 < end and data[key_end:key_end + 2] != b"\x00\x00":
        key_end += 2
    key = data[pos + 6:key_end].decode("utf-16-le", "replace")
    value_start = _align4(key_end + 2)
    value_bytes = value_length * 2 if node_type == 1 else value_length
    return key, value_start, value_length, node_type, _align4(value_start + value_bytes), end


def _vs_children(data, start, end):
    """The child nodes laid out one after the other from start to end."""
    pos = start
    for _ in range(MAX_VS_NODES):
        node = _vs_node(data, pos, end)
        if node is None:
            return
        yield node
        pos = _align4(node[5])


def _version_info_at(data, root_pos):
    """The string table of the VS_VERSIONINFO at root_pos as {name: value}, or None when this is no such resource."""
    root = _vs_node(data, root_pos, len(data))
    if root is None or root[0] != "VS_VERSION_INFO" or root[2] != VS_FIXED_INFO_BYTES or root[3] != 0:
        return None
    if struct.unpack_from("<I", data, root[1])[0] != VS_FIXED_SIGNATURE:
        return None
    values = {}
    for file_info in _vs_children(data, root[4], root[5]):
        if file_info[0] != "StringFileInfo":
            continue
        for table in _vs_children(data, file_info[4], file_info[5]):
            for entry in _vs_children(data, table[4], table[5]):
                name, value_start, value_length = entry[0], entry[1], entry[2]
                if name in VS_KEYS and name not in values and entry[3] == 1:
                    text = data[value_start:value_start + value_length * 2].decode("utf-16-le", "replace").strip("\x00 ")
                    if text:
                        values[name] = text
            break                                          # the first language table is enough
    return values


def _find_version_info(data):
    """Check each 'VS_VERSION_INFO' hit for the header and fixed-info signature a real resource has; code and data hits are skipped."""
    at = data.find(VS_ROOT_KEY)
    while at >= 6:
        try:
            values = _version_info_at(data, at - 6)
        except (struct.error, IndexError):
            values = None
        if values is not None:
            return values
        at = data.find(VS_ROOT_KEY, at + 2)
    return None


def inspect_pe(path):
    with open(path, "rb") as f:
        data = _map_file(f)                                # mapped, not read: game executables are huge
        try:
            return _pe_summary(data, path)
        finally:
            if isinstance(data, mmap.mmap):
                data.close()


def _pe_summary(data, path):
    r = {"platform": "windows", "file": os.path.basename(path)}
    try:
        version_info = _find_version_info(data)
        if version_info:
            r["version_info"] = {k: version_info[k] for k in VS_KEYS if k in version_info}
    except Exception as e:
        r["version_info_error"] = _err(e)
    try:
        pe = struct.unpack_from("<I", data, 0x3C)[0]
        opt = pe + 24
        dd = opt + (112 if struct.unpack_from("<H", data, opt)[0] == 0x20B else 96)
        sec_off, sec_size = struct.unpack_from("<II", data, dd + 4 * 8)   # security directory
        clr = struct.unpack_from("<II", data, dd + 14 * 8)
        r["dotnet"] = bool(clr[0] and clr[1])
        r["signed"] = bool(sec_off and sec_size)
        if r["signed"]:
            cert = data[sec_off:sec_off + sec_size]
            names = []
            for m in re.finditer(rb"\x06\x03\x55\x04\x03([\x0c\x13\x14\x16\x1e])([\x01-\x7f])", cert):
                v = cert[m.end():m.end() + m.group(2)[0]]
                v = v.decode("utf-16-be" if m.group(1) == b"\x1e" else "utf-8", "replace")
                if v not in names:
                    names.append(v)
            r["certificate_names"] = names[:6]
    except struct.error:
        r["error"] = "PE headers truncated"
    except Exception as e:
        r["signature_error"] = _err(e)
    m = re.search(rb"requestedExecutionLevel\s+level=[\"'](\w+)[\"']", data)
    if m:
        r["execution_level"] = m.group(1).decode()
    return r


# --------------------------------------------------------------------------
# Games: Unity, Unreal, Godot
# --------------------------------------------------------------------------
def inspect_game_dir(root, skipped=None):
    found, files = {}, []
    for dp, dn, fn in os.walk(root, followlinks=False):
        if dp[len(root):].count(os.sep) > 4:
            dn[:] = []
            continue
        files.extend(os.path.join(dp, f) for f in fn)
    skipped = {} if skipped is None else skipped
    files = _regular_in_tree(files, root, skipped)
    rel = {os.path.relpath(p, root).replace("\\", "/"): p for p in files}
    low = {k.lower(): v for k, v in rel.items()}

    unity_ggm = next((p for k, p in low.items() if k.endswith("_data/globalgamemanagers") or k.endswith("_data/data.unity3d")), None)
    il2cpp = [k for k in low if k.endswith("gameassembly.dll") or k.endswith("libil2cpp.so") or k.endswith("global-metadata.dat")]
    mono = [k for k in rel if k.lower().endswith("_data/managed/assembly-csharp.dll")]
    if unity_ggm or il2cpp or mono:
        g = {"engine": "Unity", "backend": "IL2CPP" if il2cpp else "Mono"}
        if unity_ggm:
            with open(unity_ggm, "rb") as f:
                v = re.search(rb"\b\d{1,4}\.\d+\.\d+[abfpx]\d+", f.read(4096))
            g["version"] = v.group(0).decode() if v else None
        meta = next((p for k, p in low.items() if k.endswith("global-metadata.dat")), None)
        if meta:
            with open(meta, "rb") as f:
                head = f.read(8)
            if len(head) == 8 and struct.unpack_from("<I", head)[0] == 0xFAB11BAF:
                g["il2cpp_metadata_version"] = struct.unpack_from("<i", head, 4)[0]
        g["code"] = mono or [k for k in rel if k.lower().endswith(("gameassembly.dll", "libil2cpp.so", "global-metadata.dat"))]
        g["next"] = ("decompile Assembly-CSharp.dll with ILSpy" if not il2cpp else
                     "recover types/method names with Il2CppDumper or Cpp2IL (metadata version above), then Ghidra")
        found = g
    paks = [k for k in rel if k.lower().endswith(".pak") and "/content/paks/" in "/" + k.lower()]
    if paks and not found:
        g = {"engine": "Unreal", "paks": paks[:5]}
        with open(rel[paks[0]], "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 1024))
            tail = f.read()
        i = tail.rfind(b"\xe1\x12\x6f\x5a")
        if i >= 0 and i + 8 <= len(tail):
            g["pak_format_version"] = struct.unpack_from("<I", tail, i + 4)[0]
        g["code"] = [k for k in rel if k.lower().endswith("-shipping.exe")][:3]
        g["next"] = "game code is native in the *-Shipping binary (Ghidra); assets are in the .pak files"
        found = g
    pck = next((p for k, p in low.items() if k.endswith(".pck")), None)
    if pck and not found:
        with open(pck, "rb") as f:
            head = f.read(20)
        if head[:4] == b"GDPC":
            _fmt, major, minor, patch = struct.unpack_from("<IIII", head, 4)
            found = {"engine": "Godot", "version": "%d.%d.%d" % (major, minor, patch),
                     "code": [os.path.relpath(pck, root)],
                     "next": "unpack the .pck and recover GDScript with GDRE Tools"}
    if not found:
        found = inspect_other_engines(rel)
    if found:
        found.setdefault("platform", "game")
        found.update(skipped)
    return found


# --------------------------------------------------------------------------
# More engines, recognised by the files they ship: GameMaker, Ren'Py, RPG Maker, Love2D, Cocos, Defold, Flutter
# --------------------------------------------------------------------------
GAMEMAKER_FILES = ("data.win", "game.win", "game.droid", "game.ios", "game.unx")
RPG_RGSS_ARCHIVES = {"rgssad": "RPG Maker XP", "rgss2a": "RPG Maker VX", "rgss3a": "RPG Maker VX Ace"}
FLUTTER_ENGINE_FILES = ("flutter_windows.dll", "libflutter.so", "libflutter_linux_gtk.so")


def _base(key):
    return key.rsplit("/", 1)[-1]


def _zip_has_member(path, member):
    """True when the file is a zip (also one appended to an exe) that holds `member`."""
    try:
        with zipfile.ZipFile(path) as z:
            return member in z.namelist()
    except (zipfile.BadZipFile, OSError, ValueError):
        return False


def gamemaker_info(path):
    """GameMaker data file: an IFF 'FORM' whose first chunk GEN8 starts with the debugger flag and bytecode version."""
    with open(path, "rb") as f:
        head = f.read(20)
    if head[:4] != b"FORM" or head[8:12] != b"GEN8":
        return None
    return {"bytecode_version": head[17]}


def inspect_other_engines(rel):
    names = list(rel)

    def match(test):
        return [k for k in names if test(k.lower())]

    found = None
    wins = [k for k in match(lambda k: _base(k) in GAMEMAKER_FILES) if gamemaker_info(rel[k])]
    rpa = match(lambda k: k.endswith(".rpa"))
    renpy_runtime = match(lambda k: "/renpy/" in "/" + k or k.endswith(".rpyc"))
    mz_core = match(lambda k: k.endswith("js/rmmz_core.js"))
    mv_core = match(lambda k: k.endswith("js/rpg_core.js"))
    rgss = match(lambda k: re.search(r"\.rgss(?:ad|2a|3a)$", k) is not None or re.match(r"rgss\d+[a-z]*\.dll$", _base(k)))
    love = match(lambda k: _base(k) == "love.dll" or k.endswith(".love"))
    fused = [k for k in match(lambda k: k.endswith(".exe")) if _zip_has_member(rel[k], "main.lua")]
    cocos = match(lambda k: re.match(r"(?:lib)?cocos2d[\w.\-]*\.(?:so|dll|dylib)$", _base(k)) is not None)
    defold = match(lambda k: _base(k) == "game.dmanifest")
    flutter_assets = match(lambda k: "flutter_assets/" in k)
    flutter_aot = match(lambda k: _base(k) in ("libapp.so", "app.so"))
    flutter_engine = match(lambda k: _base(k) in FLUTTER_ENGINE_FILES or "flutter.framework/" in k)

    if wins:
        found = {"engine": "GameMaker", "code": wins[:3], "bytecode_version": gamemaker_info(rel[wins[0]])["bytecode_version"],
                 "next": "open data.win in UndertaleModTool (scripts, objects, sprites); a YYC build keeps the logic in the "
                         "native executable instead (skill re-native)"}
    elif rpa or renpy_runtime:
        found = {"engine": "Ren'Py", "code": (rpa or renpy_runtime)[:5],
                 "next": "unpack .rpa archives with unrpa, decompile .rpyc scripts with unrpyc; game logic is Python + Ren'Py script"}
        if rpa:
            with open(rel[rpa[0]], "rb") as f:
                found["archive_format"] = f.read(7).decode("latin-1", "replace")
    elif mz_core or mv_core or rgss:
        archive = next((k for k in rgss if k.rsplit(".", 1)[-1].lower() in RPG_RGSS_ARCHIVES), None)
        engine = "RPG Maker MZ" if mz_core else "RPG Maker MV" if mv_core else \
            RPG_RGSS_ARCHIVES.get(archive.rsplit(".", 1)[-1].lower(), "") if archive else "RPG Maker (RGSS runtime)"
        found = {"engine": engine, "code": (mz_core or mv_core or rgss)[:5],
                 "next": ("game logic is plain JavaScript in js/ and data/*.json; read it directly" if mz_core or mv_core else
                          "Ruby scripts and data sit in the RGSS archive or Data/*.rxdata|rvdata|rvdata2; unpack your own project's archive with a RGSS archive tool")}
    elif love or fused:
        found = {"engine": "Love2D", "code": (fused or love)[:3],
                 "next": "a .love file or an exe with a zip appended is a zip: copy it, `7z x` it, and read the Lua (main.lua, conf.lua); LuaJIT bytecode needs a LuaJIT decompiler"}
    elif cocos:
        scripts = match(lambda k: k.endswith(".jsc"))
        found = {"engine": "Cocos2d-x", "code": cocos[:3], "compiled_scripts": len(scripts),
                 "next": "game logic is C++ in the executable or JavaScript in the scripts (.jsc is compiled or encrypted by the developer; "
                         "for your own game the project's build settings give the key); otherwise skill re-native"}
    elif defold:
        found = {"engine": "Defold", "code": defold[:3],
                 "next": "assets are in game.arcd/game.arci, scripts are Lua bytecode (game.scriptc): split the archive with the manifest, "
                         "then a Lua bytecode decompiler (LuaJIT or Lua 5.1 by platform)"}
    elif flutter_assets or flutter_engine or any(_base(k.lower()) == "libapp.so" for k in flutter_aot):
        found = {"engine": "Flutter", "platform": "app", "code": flutter_aot[:3] or flutter_assets[:3],
                 "debug_build": bool(match(lambda k: _base(k) == "kernel_blob.bin")),
                 "next": "release code is a Dart AOT snapshot in libapp.so / app.so: run blutter on it for class and method names, then Ghidra; "
                         "assets are readable in flutter_assets"}
    return found


def inspect_other_file(path):
    """Single files of those engines: data.win, an .rpa archive, a .love zip, an exe with a zip appended, libapp.so."""
    name = os.path.basename(path).lower()
    with open(path, "rb") as f:
        head = f.read(16)
    if head[:4] == b"FORM":
        info = gamemaker_info(path)
        if info:
            return dict(engine="GameMaker", platform="game", file=name, **info,
                        next="open it in UndertaleModTool (scripts, objects, sprites)")
    if head[:4] == b"RPA-":
        return {"engine": "Ren'Py", "platform": "game", "file": name, "archive_format": head.split(b" ")[0].decode("latin-1", "replace"),
                "next": "unpack with unrpa, then decompile .rpyc scripts with unrpyc"}
    if head[:6] == b"RGSSAD":
        return {"engine": "RPG Maker (RGSS archive)", "platform": "game", "file": name,
                "next": "unpack your own project's archive with a RGSS archive tool; scripts are Ruby"}
    if head[:4] == b"\x7fELF" and name in ("libapp.so", "app.so"):
        return {"engine": "Flutter", "platform": "app", "file": name,
                "next": "Dart AOT snapshot: run blutter on it for class and method names, then Ghidra"}
    if head[:2] in (b"MZ", b"PK") and _zip_has_member(path, "main.lua"):
        return {"engine": "Love2D", "platform": "game", "file": name,
                "next": "copy it, `7z x` it, read the Lua sources (main.lua, conf.lua)"}
    return None


# --------------------------------------------------------------------------
# dispatch + output
# --------------------------------------------------------------------------
EXE_CANDIDATES = 3
HELPER_EXE_RE = re.compile(r"(?:unins\d*|vc_?redist.*|vcredist.*|crashpad.*)\.exe$", re.I)


def _name_matches_folder(exe, folder):
    stem = re.sub(r"[\W_]+", "", os.path.splitext(os.path.basename(exe))[0]).lower()
    folder_name = re.sub(r"[\W_]+", "", os.path.basename(os.path.normpath(os.path.abspath(folder)))).lower()
    return bool(stem) and (stem == folder_name or (len(stem) >= 4 and stem in folder_name))


def _rank_executables(exes, folder):
    """Executables whose name matches the folder first, installer helpers (unins*, vc_redist*, crashpad*) last, then by size."""
    def rank(exe):
        helper = bool(HELPER_EXE_RE.match(os.path.basename(exe)))
        return (helper, not _name_matches_folder(exe, folder), -os.path.getsize(exe))
    return sorted(exes, key=rank)


def _why_chosen(exe, folder):
    if _name_matches_folder(exe, folder):
        return "its name matches the folder name"
    if HELPER_EXE_RE.match(os.path.basename(exe)):
        return "only installer or helper executables found; it is the largest"
    return "the largest .exe that is not an installer helper"


def inspect(path):
    if os.path.isdir(path):
        if os.path.isfile(os.path.join(path, "Contents", "Info.plist")) or \
                os.path.isfile(os.path.join(path, "Info.plist")):
            return inspect_app_dir(path)
        skipped = {}
        game = inspect_game_dir(path, skipped)
        if game:
            return game
        exes = []
        for dp, dn, fn in os.walk(path, followlinks=False):
            if dp[len(path):].count(os.sep) > 2:
                dn[:] = []
            exes.extend(os.path.join(dp, f) for f in fn if f.lower().endswith(".exe"))
        exes = _regular_in_tree(exes, path, {})            # same files the game walk already counted
        if exes:
            ranked = _rank_executables(exes, path)
            r = inspect_pe(ranked[0])
            r["note"] = ("inspected %s (%s); run triage.py on the folder for the rest"
                         % (os.path.basename(ranked[0]), _why_chosen(ranked[0], path)))
            others = [{"file": os.path.relpath(o, path).replace(os.sep, "/"), "bytes": os.path.getsize(o),
                       "product_name": (inspect_pe(o).get("version_info") or {}).get("ProductName")}
                      for o in ranked[1:EXE_CANDIDATES]]
            if others:
                r["other_executables"] = others
            r.update(skipped)
            return r
        return {"error": "no app bundle, game, or executable recognized; run triage.py on it"}
    with open(path, "rb") as f:
        head = f.read(4)
    if head[:2] == b"MZ":
        r = inspect_pe(path)
        engine = inspect_other_file(path)              # e.g. an exe with a Love2D zip appended
        if engine:
            r.update(engine)
        return r
    if head[:4] == b"PK\x03\x04":
        with zipfile.ZipFile(path) as z:
            names = set(z.namelist())
        if "AndroidManifest.xml" in names or "base/manifest/AndroidManifest.xml" in names:
            return inspect_apk(path)
        if any(n.startswith("Payload/") for n in names):
            return inspect_ipa(path)
        if "main.lua" in names:
            return inspect_other_file(path)
    other = inspect_other_file(path)
    if other:
        return other
    if head in (b"\xcf\xfa\xed\xfe", b"\xce\xfa\xed\xfe", b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf"):
        r = {"platform": "macho"}
        with open(path, "rb") as f:
            data = _map_file(f)
            try:
                r["slices"] = macho_slices(data)
            except Exception as e:
                r["slices"], r["slices_error"] = [], _err(e)
            finally:
                if isinstance(data, mmap.mmap):
                    data.close()
        return r
    return {"error": "not an APK, IPA, .app, PE, Mach-O, game file or game folder; run triage.py on it"}


def print_report(r):
    for k, v in r.items():
        if v in (None, [], {}, ""):
            continue
        if isinstance(v, list) and v and isinstance(v[0], dict):
            print("%s:" % k)
            for item in v[:25]:
                print("  - " + ", ".join("%s=%s" % (a, b) for a, b in item.items() if b not in (None, [], {})))
            if len(v) > 25:
                print("  ... %d more (use --json)" % (len(v) - 25))
        elif isinstance(v, list):
            print("%s: %s" % (k, ", ".join(map(str, v[:40])) + (" ... +%d" % (len(v) - 40) if len(v) > 40 else "")))
        elif isinstance(v, dict):
            print("%s: %s" % (k, ", ".join("%s=%s" % (a, b) for a, b in v.items())))
        else:
            print("%s: %s" % (k, v))


def use_utf8_output():
    """Windows pipes default to the ANSI code page; strings taken from a target may not fit it."""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def main(argv=None):
    use_utf8_output()
    ap = argparse.ArgumentParser(description="Extract platform metadata from an app, APK/IPA, PE, or game folder.")
    ap.add_argument("path")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    if not os.path.exists(args.path):
        print("error: no such path: %s" % args.path, file=sys.stderr)
        return 2
    if not os.path.isdir(args.path) and not stat.S_ISREG(os.stat(args.path).st_mode):
        print("error: not a regular file or directory (FIFO, device or socket): %s" % args.path, file=sys.stderr)
        return 2
    try:
        r = inspect(args.path)
    except (zipfile.BadZipFile, plistlib.InvalidFileException, OSError, ValueError, struct.error) as e:
        r = {"error": "%s: %s" % (type(e).__name__, e)}
    except Exception as e:                                 # last resort: still emit a report, never a traceback
        r = {"error": "internal error (partial input not reported): %s: %s" % (type(e).__name__, e)}
    if args.json:
        print(json.dumps(r, indent=2, default=str))
    else:
        print_report(r)
    return 1 if r.get("error") else 0


if __name__ == "__main__":
    raise SystemExit(main())
