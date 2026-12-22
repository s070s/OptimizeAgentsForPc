# Documentation catalog

Document types per lifecycle phase and the product factor that makes each one needed. Include a type only when its trigger holds. "Always" means every product that has code and a user.

## 1. Vision and scope
| Document | Needed when | Class |
|---|---|---|
| Vision and goals (problem, users, success measures) | always | Mandatory |
| Scope and non-goals | always | Mandatory |
| Glossary | domain terms or several authors | Recommended |
| Stakeholders and roles | team over 2 or external customers | Recommended |
| Business case, budget | funded or commercial product | Optional |

## 2. Requirements
| Document | Needed when | Class |
|---|---|---|
| Requirements pointer (to `.agents/project/REQUIREMENTS.md`, skill project-requirements) | always | Mandatory |
| User stories or use cases | several user roles or flows | Recommended |
| Non-functional targets (performance, accessibility, availability) | web or service, many users | Recommended |
| Compliance and privacy record | personal data, payments, health, children, regulated market | Mandatory |

## 3. Design
| Document | Needed when | Class |
|---|---|---|
| Architecture overview (components, data flow; text or Mermaid) | more than one module or service | Mandatory |
| Development spec pointer (to `.agents/project/SPEC.md`, skill project-spec) | a spec exists | Recommended |
| Data model and retention | data is stored | Mandatory |
| API or interface reference | other programs or teams call it | Mandatory |
| UI/UX guide (flows, states, style) | a screen or a game | Recommended |
| Decision records (ADR) | choices others may question | Recommended |
| Threat model and security notes | users, network, or secrets | Recommended |
| Game design document (mechanics, content, balance) | game | Mandatory |

## 4. Build and test
| Document | Needed when | Class |
|---|---|---|
| Contributing and setup guide | more than one developer, or open source | Mandatory |
| Agent set-up files (`AGENTS.md`, `CLAUDE.md`, `STACK.md`: skill project-init) | agents work on the repo | link only |
| Coding conventions (skill project-conventions) | always for a team | link only |
| Test plan and strategy | more than a trivial tool | Recommended |
| Test cases and results | regulated or high-risk | Optional |

## 5. Release and distribution
| Document | Needed when | Class |
|---|---|---|
| README (what, install, run) | always | Mandatory |
| Release process and checklist | released to users | Recommended |
| Changelog | versions are published | Recommended |
| Installer or store listing notes | store, installer, package registry | Recommended |
| License and third-party notices | distributed outside the team | Mandatory |

## 6. Operation and support
| Document | Needed when | Class |
|---|---|---|
| User guide or help | non-developer users | Mandatory |
| Command reference | CLI tool | Mandatory |
| Deployment and configuration guide | hosted service or server | Mandatory |
| Runbook, monitoring, backup and restore | hosted service with uptime duty | Mandatory |
| Troubleshooting and FAQ | recurring support questions | Recommended |
| Incident and postmortem log | hosted service, several users | Optional |
| Support and escalation contacts | customers | Recommended |

## 7. Maintenance and governance
| Document | Needed when | Class |
|---|---|---|
| Documentation governance (`docs/governance.md`) | always | Mandatory |
| Traceability matrix (`docs/traceability.md`) | requirements exist | Recommended |
| Placeholder register (`docs/placeholders.md`) | templates use placeholders | Mandatory |
| Roadmap | continuing development | Optional |
| Deprecation and migration notes | public interfaces or data formats | Recommended |

## Factor summary
- Users: single developer, internal team, public customers, children.
- Platform: CLI, desktop, web, mobile, game, library, service.
- Data: none, local files, user accounts, personal or payment data.
- Regulation: none, privacy law, sector rules, accessibility law.
- Distribution: not shipped, internal, package registry, store, installer, hosted.
- Team size: one, small, several teams; more people means more Mandatory process documents.

## Standard elements of every template
Title, purpose, audience, owner (role), status (draft, review, approved), version or date, last reviewed, sections with one-line instructions, related documents (relative links), change log.

## Placeholder categories
Product (`[PRODUCT_NAME]`), people (`[OWNER_ROLE]`), dates (`[RELEASE_DATE]`), technical (`[RUNTIME_VERSION]`, `[API_BASE_PATH]`), legal (`[LICENSE_NAME]`), links (`[REPO_URL]`). Each has a meaning, a source and a type; a placeholder that depends on another names it.
