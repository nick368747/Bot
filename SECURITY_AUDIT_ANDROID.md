# FrozenRun Android Remote – Security Review

Review date: 2026-12-17  
Reviewed branch: `feature/android-remote-app` (baseline `292a77ec33bfe3a6fe3bbef56db49f7f52b8508d`)  
Hardening branch: `feature/android-remote-hardening`

## Scope and limits

Static source review of the Android client, Android manifest/build configuration, Electron token bridge, remote HTTP API, Cloudflare Quick Tunnel setup, and GitHub Actions Android build. This is not a penetration test, malware scan, dependency/SBOM audit, or validation on a physical Android device.

## Findings

### Fixed on the hardening branch

- **Bearer-token destination not restricted (high):** the Android client accepted any HTTPS hostname and sent its stored bearer token to that host. A malicious or mistyped server address could therefore receive the control token. The client now accepts only HTTPS hosts below `*.trycloudflare.com`, with no custom port, path, user-info, query, or fragment. The same validation is applied immediately before every API request, so previously saved invalid URLs are rejected too.
- **Remote-access token IPC exposure (high, mitigated on this branch):** the token bridge accepts calls only from the top-level `/remote-access` page, not other local renderer pages or subframes. That page receives a per-response nonce-based Content Security Policy; Trusted Types enforcement (`require-trusted-types-for 'script'` with no page-defined policies) additionally blocks unsafe DOM script sinks. Runtime HTTP smoke coverage checks that the response nonce matches the inline script, changes between responses, and that the Trusted Types directives are present. This substantially narrows the token exposure, but it is not a substitute for runtime Electron/XSS testing.
- **Android version code (medium, fixed for CI builds):** Gradle now accepts a `versionCode` property, and the Android workflow passes GitHub Actions' monotonically increasing workflow run number. Local builds retain a fallback of `1`; any separately operated release build must also pass an increasing value.

### Open – release blockers / security work

- **Quick Tunnel is not a production hosting mode (high):** Cloudflare documents Quick Tunnels as temporary development/testing tunnels; anyone who knows the generated URL can reach the tunnel endpoint. The bearer token remains mandatory, but a production deployment should use a named Cloudflare Tunnel and an explicit access policy, with the origin still bound to loopback. Do not treat the random URL as authentication.
- **Residual renderer HTML-sink review (medium):** static inspection found the known dynamic dashboard/chat/terminal HTML sinks escape untrusted text or constrain inserted markup to fixed templates; status/error labels are generally assigned through `textContent`. Microsoft device-login links now use a fixed HTTPS destination instead of a server-provided URL. The other desktop pages still do not have a strict nonce-based CSP, so a future missed sink could still turn into same-origin script execution and authenticated bot control. Keep the broader renderer CSP/sink audit and dynamic testing open; do not treat the current review as proof that no XSS exists.
- **Forwarded HTTPS header trust (medium):** the server considers a request secure when `X-Forwarded-Proto: https` is present. This is safe only when that header is set/overwritten by the trusted local tunnel proxy. Validate the proxy boundary and reject client-supplied forwarded headers where they can reach the origin directly.
- **Android updater cannot yet be treated as a production update channel (high, partially addressed):** the workflow now has an opt-in signed-release path for `android-vX.Y.Z` tags or a manual release build. It requires the four protected GitHub Actions secrets documented in `android/README.md`, verifies the APK signature, and uploads an artifact only; it does not publish a release. This path has not yet been tested because the signing secrets and stable keystore are not configured/verified here. Do not distribute the debug APK as an update. After configuring the secrets, test installation and an in-place update using the same keystore before publishing anything.

- **EncryptedSharedPreferences is deprecated (low):** AndroidX marks this API deprecated in Security Crypto 1.1.0. The current app disables Android backup, which avoids the documented encrypted-preferences restore/key mismatch issue. Plan migration to direct Android Keystore-backed encryption with a migration path for existing saved credentials.
- **Single shared desktop token (medium):** the same bearer token is used by all paired Android installations. Rotating it revokes all clients, but individual device revocation and per-device scopes are not available. Consider pairing with separately revocable device credentials and limiting sensitive operations.
- **No physical-device / dynamic security validation yet:** TLS interception behavior, Android install/update behavior, app lifecycle, backup/restore, and actual Cloudflare header behavior have not been tested on a device.

## Positive controls observed

- Desktop server binds to `127.0.0.1`.
- Desktop token is generated from 32 random bytes and stored using Electron `safeStorage`.
- Android app requires HTTPS, disables cleartext traffic, and stores the access token in AndroidX encrypted preferences.
- Remote API uses a separate bearer-token gate, constant-time token comparison, request-size limiting, and a narrow route allowlist.
- Remote status strips Microsoft device-login codes and verification URLs.
- APK download validates the GitHub asset URL and SHA-256 digest; Android's package installer also enforces signing-certificate continuity for updates.
- Android manifest disables backup and the FileProvider is not exported.

## External guidance consulted

- Android Network Security Configuration and TLS guidance: https://developer.android.com/privacy-and-security/security-config and https://developer.android.com/privacy-and-security/security-ssl
- Android encrypted preferences API deprecation: https://developer.android.com/reference/androidx/security/crypto/EncryptedSharedPreferences
- Cloudflare Quick Tunnels: https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/
- OWASP MASVS Network and Authentication controls: https://mas.owasp.org/MASVS/08-MASVS-NETWORK/ and https://mas.owasp.org/MASVS/07-MASVS-AUTH/
- OWASP Android app signing: https://mas.owasp.org/MASTG/knowledge/android/MASVS-RESILIENCE/MASTG-KNOW-0003/

## Release policy

Do not merge this branch into `main` or publish an Android APK until the release-signing workflow, monotonically increasing versionCode, and the high-priority renderer/token exposure review are resolved and CI/device tests pass.
