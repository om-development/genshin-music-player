# Encrypted `.gmlib` Package Format

`.gmlib` schema version 1 is a single authenticated-encryption envelope. All integer fields are unsigned little-endian.

## Envelope

| Offset | Size | Meaning |
|---:|---:|---|
| 0 | 8 | Magic/version bytes `GMLIB\0\x01\0` |
| 8 | 4 | Argon2id memory cost in KiB (accepted range: 32768–131072; writer uses 65536) |
| 12 | 16 | Random per-package salt |
| 28 | 24 | Random XChaCha20-Poly1305 nonce |
| 52 | remaining | Ciphertext followed by the AEAD tag |

The 32-byte key is derived from the user-entered password with Argon2id v1.3, 3 iterations, 1 lane, and the memory cost in the envelope. The magic/version bytes are authenticated as AEAD associated data. The password and derived key are never serialized or stored. The app clears its temporary key buffer after constructing the cipher; the password is held only in process memory for the import operation.

The complete encrypted file SHA-256 comes from the public repository manifest and is checked before Argon2id or decryption. Authentication failure is intentionally reported generically as a wrong password or corrupt package.

## Decrypted payload

The plaintext begins with a 4-byte manifest length, then a UTF-8 JSON `PackageManifest`:

```json
{
  "schemaVersion": 1,
  "repositoryId": "collection-2026",
  "version": "2026.10.1",
  "songs": [
    { "path": "songs/example.mid", "sha256": "...", "size": 1234 }
  ]
}
```

Each manifest entry is followed in order by a 2-byte UTF-8 filename length, filename bytes, an 8-byte content length, and the exact song bytes. Only flat basenames under `songs/` are accepted; separators, traversal, absolute paths, control characters, duplicate paths, unlisted entries, trailing bytes, and per-song hash/size mismatches are rejected. The current limits are 10,000 entries, 4 MiB manifest, 32 MiB per song, and 256 MiB total plaintext songs. Every score is validated by the existing Library scanner before any database or managed-file change.

The import then uses the Library's SHA-256 identity and performs a staged filesystem + SQLite transaction. Duplicate file bytes resolve to the existing song regardless of repository or filename. A failed validation, wrong password, corrupt package, or failed commit imports zero songs and does not update repository metadata.

This format uses Argon2id and XChaCha20-Poly1305 from maintained RustCrypto crates; it does not define custom cryptographic primitives. Version 1 is not a ZIP archive and has no compression layer.
