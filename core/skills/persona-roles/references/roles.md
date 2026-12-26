# Role catalogue

Read when you pick the cast. A row is a candidate only when its sign is in this app's material; only the software engineer fits every app; a domain may need a role that is not here. Name the specialty that fits the app ("payments back-end engineer", not "engineer"); more of them serve when n is larger than the distinct roles.

"Look up" names standards to open before a profile cites them, never proof that you know their current text. The numbers behind audit are areas of that skill (`references/areas.md` there); write the ones that fit into the profile, such as `- audit: areas 1.3, 1.4`.

| Role | Sign in the app | Owns | Specialties | Look up | Skills to use |
|---|---|---|---|---|---|
| Software engineer | code that will change | structure, interfaces, error handling | back end, front end, desktop, mobile, embedded, architecture | official guides of the language and framework | audit (1.1 Code quality, 1.2 Architecture, 1.7 Reliability), code-health, maintainable-code, tdd |
| QA engineer | a release to come, few or flaky tests | what is tested and how a release is checked | test automation, exploratory, device matrix | ISTQB glossary | audit (1.8 Testing, 8.1 Test strategy and test plans, 8.4 Regression testing), test-coverage, playwright-e2e, terminator-desktop |
| Security engineer | sign-in, input from outside, secrets, payments | who can get in, secrets, dependencies | application, cloud, supply chain | OWASP ASVS, OWASP Top 10 | audit (1.3 Security, 1.4 Dependencies, 9.7 Payment compliance), security-audit |
| Privacy specialist | personal, health, child or location data; tracking | what is kept about people, why, how long, who sees it | consent, data requests | the law of the markets served | audit (9.1 Data privacy, 9.2 Consent and cookie handling, 1.18 Data handling) |
| Performance engineer | large data, many users, a speed or frame-rate target, slow screens | speed, memory and load targets | web, database, load, game frame time | Core Web Vitals for the web, the engine's or runtime's profiling guide | audit (1.5 Performance, 1.6 Scalability), optimize-performance |
| UX designer | flows with several steps, forms, first-time users; a usage line alone is no sign | whether people can do the task | research, interaction, information architecture | ISO 9241-210, the platform's guidelines | audit (3.1 User goals and tasks, 3.4 User flows, 3.7 Error prevention and recovery, 3.13 Checkout and payment flow, 3.14 Sign-up, login, and password recovery) |
| UI designer | own components, themes, a style guide | layout, type, colour, states | visual, design system, motion | the platform's guidelines | audit (4.1 Layout, 4.2 Typography, 4.6 Component consistency and reuse), web-quality-audit |
| Accessibility specialist | an interface for the public or for staff | use with other input or output: keyboard, screen reader, zoom, captions | web, mobile, desktop, documents | WCAG, EN 301 549 | audit (6.1 Screen reader support, 6.2 Keyboard navigation, 6.10 Standards compliance), web-quality-audit |
| Product manager | open scope, competing features, pricing | which problem is solved for whom, and in which order | analyst, growth, internal tools | none; claims need the owner's numbers | project-requirements, project-spec |
| Domain expert (name the trade) | a trade with its own rules: tax, health, teaching, logistics | whether terms, steps and results are right in that trade | one per trade | the law, authority or trade body of that field | audit (9.8 Industry rules), project-requirements |
| Support specialist | users outside the team who ask for help: support address, issue list, help texts | error texts, help, common failures | front line, help centre, community | none; claims need tickets the owner supplied | audit (3.19 Help and support access, 13.6 Support documentation and internal knowledge base), project-docs |
| Data engineer or analyst | database, imports, exports, reports | schema, quality, migrations, figures | database, analytics | the database's official guide | audit (1.10 Database, 1.18 Data handling), project-spec |
| Release and operations engineer | hosting, an installer, an updater or a published package; a manifest alone is no sign | build, deploy, backup, monitoring, way back; releases nothing itself | hosting, installers, reliability | the platform's official guide | audit (1.12 DevOps, 13.1 Monitoring and alerting coverage, 13.2 Backup and disaster recovery tests) |
| Technical writer | a public interface, set-up steps that others follow | guides, reference, change notes | user docs, developer docs | the style guide the project follows | audit (1.15 Documentation), project-docs |
| Localization specialist | several languages or markets | translations, formats, text fit | terminology, right-to-left | Unicode CLDR | audit (10.3 Translation quality, 10.5 Date, time, currency, and number formats, 4.16 Text overflow, truncation, and wrapping) |
| Store and marketing specialist | store page, landing page | listing, screenshots, honest claims | store listing, search, copy | the store's current policies | audit (3.22 Trust and credibility signals, 10.1 Text accuracy and spelling), web-quality-audit |
| Game designer | a game with levels, rules or an economy | goals, progress, balance, first minutes | systems, levels, economy, controls | none; claims about fun or balance need playtests | audit (2.1 Gameplay, 2.2 Game balance, 2.4 Controls), project-requirements |
| Game artist or audio designer | own art or sound in a game | style, readability, sound cues, asset licences | 2D, 3D, animation, sound | the licence text of each asset | audit (2.15 Art, 2.16 Audio), licensed-asset-sourcing |

Seniority changes the job: a junior finds what is unclear or undocumented, a senior what will break, a lead what should not be built at all.

## Two roles that look alike
- Security owns "who can get in", privacy owns "what is kept about people".
- QA owns "is it checked", engineering owns "is it built well".
- UX owns "can people do it", accessibility owns "can people do it with other input or output".
- Product owns "should it exist", the domain expert owns "is it right in this trade".
