---
paths:
  - "**/*.cs"
  - "**/*.csproj"
  - "**/*.sln"
  - "**/*.props"
  - "**/*.targets"
  - "**/global.json"
---

  - C#: `roslynator analyze <sln|csproj> -v m` → `roslynator fix <sln|csproj> -v m` → `dotnet format` → build/test; analyzer packages or `.editorconfig` severities = project decision (ask).
