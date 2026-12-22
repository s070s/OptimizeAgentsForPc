# Audit areas

The owner's catalog of 14 domains, with its numbering: name an area as `3.7` (domain 3, area 7) or by domain and number (`UX 7`), a whole domain by its number or name. Every area lists its **evidence** (what answers it: `code`, `config`, `git history`, `docs and content`, `running app`, `owner data`) and what **checks** it: deterministic tools and skills first, the model for what they cannot judge.

- `running app`: checked live (browser or desktop automation, headless game tests); when none can run, the report marks the area "not checked live" with the reason.
- `owner data`: audited only from files or exports the owner supplies; without them the area is listed as "needs input: <what>", and no number is invented.

`auto` picks domains from the stack and scope: domain 1 for any code, 8 when tests exist, 2 for a game engine project, 3, 4 and 6 for a user interface, 10 when locale files exist; never 7, 11 or 12 (owner data only).

## 1. Software Development

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 1.1 | Code quality: readability, naming, structure, duplication | code | code-health (linters, type checks) |
| 1.2 | Architecture: layers, modules, coupling, design patterns | code | model on the code |
| 1.3 | Security: authentication, authorization, input validation, secrets, encryption | code | security-audit (scanners), then the model |
| 1.4 | Dependencies: outdated, vulnerable, or unlicensed packages | code | security-audit (osv-scanner), dependency-upgrades |
| 1.5 | Performance: speed, memory, CPU, database queries | code, running app | optimize-performance, measure |
| 1.6 | Scalability: behavior under more users or data | code, running app | measure (load runs), then the model |
| 1.7 | Reliability: error handling, retries, failover, uptime | code | model on the code |
| 1.8 | Testing: unit, integration, end-to-end, coverage, flaky tests | code | test-coverage, flake-triage, gate-and-ci-verdict |
| 1.9 | API design: consistency, versioning, documentation, error codes | code | model on the code |
| 1.10 | Database: schema, indexes, migrations, backups | code, config | model on schema and migrations |
| 1.11 | Logging and monitoring: logs, alerts, tracing, metrics | code, config | model on the code |
| 1.12 | DevOps: build, CI/CD, deployment, rollback, environments | config | model on build and CI config |
| 1.13 | Infrastructure and cloud: configuration, cost, access rights | config | model on infrastructure config |
| 1.14 | Technical debt: known shortcuts and their risk | code | code-health, wired-one-end-hunter |
| 1.15 | Documentation: README, code comments, runbooks, onboarding | docs and content | model (docs vs code drift) |
| 1.16 | Version control: branching, commit history, review process | git history | git-gh (log, branches, reviews) |
| 1.17 | Configuration management: settings, feature flags, environment differences | config | model on settings and flags |
| 1.18 | Data handling: storage, retention, deletion, backups | code, config | model on the code |
| 1.19 | Concurrency: race conditions, deadlocks, thread safety | code | model on the code |
| 1.20 | Compatibility: operating systems, browsers, devices, versions | running app | playwright-e2e (browsers), terminator-desktop |
| 1.21 | Maintainability: ease of change and handover | code | code-health, measure (tokei) |
| 1.22 | Open-source license compliance | code | the package manager's license list, then the model |

## 2. Game Development

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 2.1 | Gameplay: core loop, mechanics, fun factor | running app | headless game tests or the engine test runner, then the model |
| 2.2 | Game balance: difficulty, economy, progression, rewards | running app | headless game tests or the engine test runner, then the model |
| 2.3 | Level design: layout, pacing, flow, dead ends | running app | headless game tests or the engine test runner, then the model |
| 2.4 | Controls: input response, mappings, gamepad, touch, keyboard | running app | headless game tests or the engine test runner, then the model |
| 2.5 | Camera: angles, clipping, motion comfort | running app | headless game tests or the engine test runner, then the model |
| 2.6 | Performance: frame rate, load times, memory, battery, heat | running app | optimize-performance, measure |
| 2.7 | Physics and collision: bugs, clipping, falling through the world | code, running app | headless game tests, then the model |
| 2.8 | AI behavior: enemies, NPCs, pathfinding | code, running app | headless game tests, then the model |
| 2.9 | Save and load system: data loss, corruption, cloud sync | code, running app | headless game tests (save, load, corrupt) |
| 2.10 | Multiplayer and network: lag, desync, matchmaking, server load | code, running app | model on the code, live sessions if available |
| 2.11 | Anti-cheat and exploits: hacks, duping, sequence breaks | code, running app | model on the code, headless runs |
| 2.12 | Progression blockers: soft locks and hard locks | code, running app | headless game tests, wired-one-end-hunter |
| 2.13 | Tutorial and onboarding: how well players learn the game | running app | headless game tests or the engine test runner, then the model |
| 2.14 | Narrative: story, dialogue, consistency, pacing | running app | headless game tests or the engine test runner, then the model |
| 2.15 | Art: style consistency, asset quality, animation | running app, code | licensed-asset-sourcing (licenses), then the model |
| 2.16 | Audio: music, sound effects, voice, mixing, volume balance | running app, code | licensed-asset-sourcing (licenses), then the model |
| 2.17 | Visual effects: clarity, readability, performance cost | running app | headless game tests or the engine test runner, then the model |
| 2.18 | Game UI and HUD: clarity, clutter, information priority | running app | headless game tests or the engine test runner, then the model |
| 2.19 | Monetization: in-app purchases, ads, fairness, pay-to-win risk | code, owner data | model on the code and supplied store data |
| 2.20 | Live operations: updates, events, patches, server stability | owner data | model on supplied release and incident notes |
| 2.21 | Platform requirements: console, store, and certification rules | owner data | model on supplied platform rules |
| 2.22 | Age rating and content compliance | owner data | model on supplied rating rules |
| 2.23 | Localization: language, culture, text fit, voice | docs and content, running app | model on locale files and screenshots |
| 2.24 | Accessibility in games: colorblind modes, subtitles, remapping, difficulty options | running app | headless game tests or the engine test runner, then the model |
| 2.25 | Player retention and churn: where players quit | owner data | model on supplied analytics |
| 2.26 | Build size and install size | config | measure (build output size) |
| 2.27 | Mod and user-generated content safety (if supported) | code | model on the code |

## 3. UX (User Experience)

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 3.1 | User goals and tasks: can users do what they came to do | running app | playwright-e2e or terminator-desktop, then the model |
| 3.2 | Information architecture: structure, labels, categories | running app | playwright-e2e or terminator-desktop, then the model |
| 3.3 | Navigation: findability, menus, back behavior, breadcrumbs | running app | playwright-e2e or terminator-desktop, then the model |
| 3.4 | User flows: steps, drop-off points, dead ends | running app | playwright-e2e or terminator-desktop, then the model |
| 3.5 | Onboarding and first-time use | running app | playwright-e2e or terminator-desktop, then the model |
| 3.6 | Task efficiency: clicks, time, effort | running app | playwright-e2e or terminator-desktop, then the model |
| 3.7 | Error prevention and recovery: warnings, undo, clear messages | running app | playwright-e2e or terminator-desktop, then the model |
| 3.8 | Feedback and system status: loading, success, failure signals | running app | playwright-e2e or terminator-desktop, then the model |
| 3.9 | Consistency across screens and platforms | running app | playwright-e2e or terminator-desktop, then the model |
| 3.10 | Cognitive load: too many choices or too much information | running app | playwright-e2e or terminator-desktop, then the model |
| 3.11 | Search and filtering: quality of results | running app | playwright-e2e or terminator-desktop, then the model |
| 3.12 | Forms and data entry: fields, validation, autofill | running app | playwright-e2e or terminator-desktop, then the model |
| 3.13 | Checkout and payment flow (if applicable) | running app | playwright-e2e in a test mode only, never a real payment |
| 3.14 | Sign-up, login, and password recovery | running app | playwright-e2e or terminator-desktop, then the model |
| 3.15 | Content clarity: wording, tone, microcopy | running app | playwright-e2e or terminator-desktop, then the model |
| 3.16 | Personalization and recommendations | code, running app | model on the code and the running app |
| 3.17 | Notifications: timing, volume, usefulness | running app | playwright-e2e or terminator-desktop, then the model |
| 3.18 | Empty, loading, and error states | running app | playwright-e2e or terminator-desktop, then the model |
| 3.19 | Help and support access: FAQ, chat, contact | running app | playwright-e2e or terminator-desktop, then the model |
| 3.20 | Mobile and responsive experience | running app | playwright-e2e or terminator-desktop, then the model |
| 3.21 | Cross-device continuity | running app | playwright-e2e or terminator-desktop, then the model |
| 3.22 | Trust and credibility signals | running app | playwright-e2e or terminator-desktop, then the model |
| 3.23 | Heuristic evaluation (expert review against known usability rules) | running app | playwright-e2e or terminator-desktop, then the model |
| 3.24 | Usability testing results | owner data | model on supplied test results |
| 3.25 | User research gaps: personas, interviews, surveys | owner data | model on supplied research |
| 3.26 | Analytics review: funnels, heatmaps, session recordings | owner data | model on supplied analytics |
| 3.27 | Emotional response and satisfaction | owner data | model on supplied surveys |

## 4. UI (User Interface)

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 4.1 | Layout: grid, spacing, alignment, hierarchy | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.2 | Typography: font choice, sizes, line length, readability | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.3 | Color: palette, contrast, meaning, consistency | running app | web-quality-audit (contrast), then the model |
| 4.4 | Icons: clarity, style, consistent meaning | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.5 | Buttons and controls: size, state, placement | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.6 | Component consistency and reuse | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.7 | Visual hierarchy: what draws attention first | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.8 | Responsive behavior: screen sizes and orientation | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.9 | Touch targets and tap areas | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.10 | Interaction states: hover, focus, pressed, disabled | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.11 | Animations and transitions: purpose, speed, smoothness | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.12 | Imagery and illustration quality | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.13 | Dark mode and theme support | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.14 | Data display: tables, charts, lists | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.15 | Modal, popup, and overlay use | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.16 | Text overflow, truncation, and wrapping | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.17 | Visual bugs: misalignment, clipping, overlap | running app | playwright-e2e or terminator-desktop screenshots, then the model |
| 4.18 | Design-to-implementation match (design file vs real build) | owner data, running app | model: design file vs screenshots |
| 4.19 | Brand consistency | owner data, running app | model on supplied brand guidelines |
| 4.20 | Platform guidelines compliance (iOS, Android, Windows, Web) | running app | playwright-e2e or terminator-desktop screenshots, then the model |

## 5. Design System and Visual Design

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 5.1 | Design system completeness: tokens, components, rules | code, owner data | model on tokens and components |
| 5.2 | Style guide and brand guidelines | owner data | model on supplied design files |
| 5.3 | Component library versus real usage | code, owner data | model: component library vs usage in code |
| 5.4 | Naming and file organization in design tools | owner data | model on supplied design files |
| 5.5 | Design handoff quality | owner data | model on supplied design files |
| 5.6 | Visual identity: logo, color, tone | owner data | model on supplied design files |
| 5.7 | Iconography and illustration set consistency | owner data | model on supplied design files |
| 5.8 | Motion design guidelines | owner data | model on supplied design files |
| 5.9 | Print and marketing material consistency | owner data | model on supplied design files |
| 5.10 | Design debt: old or duplicate patterns | code, owner data | model on duplicate patterns in code |

## 6. Accessibility

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 6.1 | Screen reader support | running app | web-quality-audit, lighthouse; desktop: terminator-desktop |
| 6.2 | Keyboard navigation | running app | web-quality-audit, lighthouse; desktop: terminator-desktop |
| 6.3 | Color contrast | running app | web-quality-audit, lighthouse; desktop: terminator-desktop |
| 6.4 | Text size and zoom | running app | web-quality-audit, lighthouse; desktop: terminator-desktop |
| 6.5 | Alternative text for images | running app | web-quality-audit, lighthouse; desktop: terminator-desktop |
| 6.6 | Captions and transcripts | running app, docs and content | model on media and transcripts |
| 6.7 | Focus order and focus visibility | running app | web-quality-audit, lighthouse; desktop: terminator-desktop |
| 6.8 | Motion and flashing content safety | running app | web-quality-audit, lighthouse; desktop: terminator-desktop |
| 6.9 | Form labels and error announcements | running app | web-quality-audit, lighthouse; desktop: terminator-desktop |
| 6.10 | Standards compliance (WCAG, ADA, EN 301 549) | running app | web-quality-audit, lighthouse; legal reading needs owner data |
| 6.11 | Cognitive accessibility: simple language, clear steps | running app, docs and content | model on the running app |
| 6.12 | Motor accessibility: alternative inputs, timing limits | running app | web-quality-audit, lighthouse; desktop: terminator-desktop |

## 7. End User Complaints and Feedback

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 7.1 | Complaint volume and trends over time | owner data | model on supplied exports |
| 7.2 | Complaint categories: bugs, billing, usability, performance, content | owner data | model on supplied exports |
| 7.3 | Top recurring issues | owner data | model on supplied exports |
| 7.4 | Severity and impact of each issue | owner data | model on supplied exports |
| 7.5 | Resolution time and first-response time | owner data | model on supplied exports |
| 7.6 | Resolution rate and reopen rate | owner data | model on supplied exports |
| 7.7 | Support channel review: email, chat, phone, social media | owner data | model on supplied exports |
| 7.8 | Support agent quality and scripts | owner data | model on supplied exports |
| 7.9 | App store and website review analysis | owner data | model on supplied exports |
| 7.10 | Social media sentiment | owner data | model on supplied exports |
| 7.11 | Net Promoter Score (NPS) and satisfaction scores | owner data | model on supplied exports |
| 7.12 | Refund and cancellation reasons | owner data | model on supplied exports |
| 7.13 | Churn reasons | owner data | model on supplied exports |
| 7.14 | Feature requests versus delivered features | owner data | model on supplied exports |
| 7.15 | Complaint-to-fix traceability: did complaints lead to changes | owner data | model on supplied exports |
| 7.16 | Escalation process | owner data | model on supplied exports |
| 7.17 | Communication quality: tone, clarity, honesty | owner data | model on supplied exports |
| 7.18 | Repeat complainers and high-value customer issues | owner data | model on supplied exports |
| 7.19 | Regulatory complaints (consumer protection, data privacy) | owner data | model on supplied exports |
| 7.20 | Feedback collection methods: surveys, in-app forms, community forums | owner data | model on supplied exports |

## 8. Quality Assurance and Testing Process

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 8.1 | Test strategy and test plans | code, docs and content | model on tests and test docs |
| 8.2 | Manual versus automated testing balance | code | test-coverage, then the model |
| 8.3 | Bug tracking: severity, priority, aging bugs | owner data | model on supplied tracker exports and docs |
| 8.4 | Regression testing | code, config | gate-and-ci-verdict, then the model |
| 8.5 | Release criteria and sign-off | owner data | model on supplied tracker exports and docs |
| 8.6 | Beta and playtest programs | owner data | model on supplied tracker exports and docs |
| 8.7 | Device and platform test matrix | config, owner data | model on CI matrix and supplied device list |
| 8.8 | Load, stress, and soak testing | running app | measure (load and soak runs) when the owner allows them |
| 8.9 | Security testing (penetration tests) | owner data | model on supplied tracker exports and docs |
| 8.10 | Localization testing | code | model on locale tests |
| 8.11 | Escaped defects: bugs found by users instead of testers | owner data | model on supplied tracker exports and docs |

## 9. Legal, Privacy, and Compliance

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 9.1 | Data privacy: GDPR, CCPA, and local laws | owner data | model on supplied policies (never legal advice) |
| 9.2 | Consent and cookie handling | running app, code | playwright-e2e (banner, stored consent), then the model |
| 9.3 | Terms of service and privacy policy accuracy | owner data | model on supplied policies (never legal advice) |
| 9.4 | Children's data and age protection (COPPA) | owner data | model on supplied policies (never legal advice) |
| 9.5 | Intellectual property and asset licenses | code, owner data | licensed-asset-sourcing, the package manager's license list |
| 9.6 | Third-party SDK and tracking review | code | model on dependencies and network calls |
| 9.7 | Payment compliance (PCI DSS) | code, owner data | security-audit, then the model |
| 9.8 | Industry rules (health, finance, gambling, loot boxes) | owner data | model on supplied policies (never legal advice) |
| 9.9 | Accessibility law compliance | running app, owner data | web-quality-audit; legal reading needs owner data |
| 9.10 | Data breach readiness and reporting process | owner data | model on supplied policies (never legal advice) |
| 9.11 | Export and regional restrictions | owner data | model on supplied policies (never legal advice) |

## 10. Content and Localization

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 10.1 | Text accuracy and spelling | docs and content | model on content and locale files |
| 10.2 | Tone of voice consistency | docs and content | model on content and locale files |
| 10.3 | Translation quality | docs and content | model on content and locale files |
| 10.4 | Cultural suitability | owner data | model on supplied market notes |
| 10.5 | Date, time, currency, and number formats | code | model on formatting code and locale files |
| 10.6 | Right-to-left language support | running app | playwright-e2e with an RTL locale |
| 10.7 | Legal and age-appropriate content | docs and content, owner data | model on content and supplied rules |
| 10.8 | Content freshness (outdated information) | docs and content | model on content and locale files |

## 11. Business and Product

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 11.1 | Product goals versus actual results | owner data | model on supplied metrics and plans |
| 11.2 | Key metrics: users, retention, conversion, revenue | owner data | model on supplied metrics and plans |
| 11.3 | Pricing and plans | owner data | model on supplied metrics and plans |
| 11.4 | Competitor comparison | owner data | model on supplied metrics and plans |
| 11.5 | Roadmap quality and priorities | owner data | model on supplied metrics and plans |
| 11.6 | Feature usage: used versus unused features | owner data | model on supplied metrics and plans |
| 11.7 | Market fit and target audience match | owner data | model on supplied metrics and plans |
| 11.8 | Cost review: development, hosting, support | config, owner data | model on hosting config and supplied bills |
| 11.9 | Risk register | owner data | model on supplied metrics and plans |
| 11.10 | Vendor and third-party dependency risk | code, owner data | model on dependencies and supplied contracts |

## 12. Team and Process

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 12.1 | Development workflow and release cadence | git history, config | git-gh (tags, release cadence), CI config |
| 12.2 | Code review practice | git history | git-gh (PR reviews) |
| 12.3 | Communication between design, development, QA, and support | owner data | model on supplied process notes |
| 12.4 | Requirements quality: clear, testable, complete | owner data | model on supplied process notes |
| 12.5 | Estimation and delivery accuracy | owner data | model on supplied process notes |
| 12.6 | Knowledge sharing and bus factor (risk if one person leaves) | git history | git-gh (authors per area) |
| 12.7 | Incident response and post-mortems | owner data | model on supplied process notes |
| 12.8 | Tooling and automation | config | model on scripts and CI config |
| 12.9 | Security training and awareness | owner data | model on supplied process notes |

## 13. Operations and Support Readiness

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 13.1 | Monitoring and alerting coverage | code, config | model on logging and alert config |
| 13.2 | Backup and disaster recovery tests | owner data | model on supplied runbooks and reports |
| 13.3 | Service level targets (SLA/SLO) and actual results | owner data | model on supplied runbooks and reports |
| 13.4 | Capacity planning | owner data | model on supplied runbooks and reports |
| 13.5 | Maintenance windows and update process | docs and content | model on runbooks |
| 13.6 | Support documentation and internal knowledge base | docs and content | model on support docs |
| 13.7 | Customer-facing status page and outage communication | owner data | model on supplied runbooks and reports |

## 14. Environmental and Ethical

| Area | Covers | Evidence | Checked by |
|---|---|---|---|
| 14.1 | Energy and resource use (device battery, server load) | running app | measure, optimize-performance |
| 14.2 | Dark patterns: tricks that push users into actions | running app | model on the running app |
| 14.3 | Addictive design and player wellbeing | running app | model on the running app |
| 14.4 | Fairness and bias in algorithms | code, owner data | model on the code and supplied outcome data |
| 14.5 | Transparency of data use and AI features | running app, docs and content | model on the running app and privacy text |
| 14.6 | Inclusive representation in content and characters | docs and content | model on content |
