# Security Policy

## Reporting a vulnerability

Please do not report vulnerabilities, credentials, API keys, private logs, or other sensitive material in a public GitHub issue.

For suspected vulnerabilities or accidental secret exposure, contact the repository maintainers privately through the security contact configured for the repository. Include a concise description, affected version or commit, reproduction steps that do not disclose secrets, and the potential impact.

## API keys and configuration

`config.json` is a local runtime file and must not be committed. Use `config.example.json` as a template. If an API key is ever committed, revoke and rotate it immediately; deleting the file from the working tree does not remove it from Git history.

The optional output judge can send bounded excerpts of selected tool output to the configured decision provider. Do not enable it when that data is not appropriate to send to the provider.
