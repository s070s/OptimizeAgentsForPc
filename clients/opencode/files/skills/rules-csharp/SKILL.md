---
name: rules-csharp
description: "Use before editing or checking C# code: .cs, .csproj, .sln, .props, .targets, global.json files. Analyzer, fixer and format order."
---

- C#: `roslynator analyze <sln|csproj> -v m` → `roslynator fix <sln|csproj> -v m` → `dotnet format` → build/test; analyzer packages or `.editorconfig` severities = project decision (ask).
