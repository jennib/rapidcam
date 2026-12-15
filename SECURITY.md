# Security Policy

## Scope

RapidCAM runs in the browser (rapidcam.app) and as an Electron desktop app. Designs are processed locally; nothing is sent anywhere unless you choose to. Things in scope:

- Malicious SVG, DXF, STL, image, tool-library or `.rcam` files opened or imported by the user
- Share links (`#hub=` and design links) that open a design
- The rcamhub sign-in and save flow (OAuth with PKCE against rcamhub.com)
- The desktop app's shell: file associations, IPC between the window and the main process, and its Content Security Policy
- Machine connections: Web Serial, and the local gSender / ncSender handoff
- The opt-in analytics and session replay (PostHog)

rcamhub.com itself is a separate service; report issues with it the same way.

## Reporting a vulnerability

If you find a security issue, please **do not open a public issue**. Instead, report it privately through GitHub's [Report a vulnerability](https://github.com/jennib/rapidcam/security/advisories/new) form, including:

- A description of the vulnerability
- Steps to reproduce
- Any proof-of-concept file or code

You will receive a response within 5 business days. If the issue is confirmed, a fix will be prioritised for the next release and you will be credited (unless you prefer to remain anonymous).

## Supported versions

Only the latest release is actively maintained.
