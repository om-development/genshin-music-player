# Repository Manifest Format

Schema version 1 is a UTF-8 JSON object served at a public HTTP(S) URL. It contains no credentials, OAuth tokens, or passwords. The app accepts public generic HTTP(S) manifests and public/shared Google Drive manifest files. Drive access is anonymous and does not bypass sharing restrictions.

```json
{
  "schemaVersion": 1,
  "repositoryId": "collection-2026",
  "name": "Music Collection",
  "version": "2026.10.1",
  "packageUrl": "https://example.org/collection.gmlib",
  "packageSize": 123456,
  "packageSha256": "64-lowercase-or-uppercase-hex-characters",
  "songCount": 42,
  "updatedAt": "2026-10-27T00:00:00Z",
  "minimumAppVersion": "0.2.0"
}
```

`repositoryId` identifies repository metadata only. Songs remain identified and deduplicated by the SHA-256 of their original file bytes in the local Library. `packageSha256` is the SHA-256 of the complete encrypted `.gmlib` object and is verified before password derivation or decryption. `packageSize` is exact and bounded by the app. The `packageUrl` can be a direct public HTTP(S) object URL, a public/shared Google Drive file URL, or `gdrive:<file-id>`. Google Drive manifests must be directly accessible as public/shared JSON; sign-in, browser scraping, confirmation-page parsing, authenticated OAuth, and restriction bypass are unsupported.

Unknown fields, malformed URLs, embedded URL credentials, invalid identifiers, inconsistent sizes, and invalid hash strings are rejected. Passwords are provided separately at import time and are never part of this document.
