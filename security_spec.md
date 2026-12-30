# YuCine Security Specification

## Data Invariants
1. Every document under `/users/{userId}` and its subcollections is strictly owned by `userId` (`request.auth.uid == userId && incoming.ownerId == userId`).
2. Anonymous guest accounts (`request.auth.token.firebase.sign_in_provider == 'anonymous'`) can never read or write `/users/{userId}/private/telegram`.
3. `encryptedSession` must strictly match the AES-256-GCM versioned envelope pattern `^v1:[A-Za-z0-9_\-+/=]+:[A-Za-z0-9_\-+/=]+:[A-Za-z0-9_\-+/=]+$`. Plaintext Telegram session strings are rejected by the database rules.
4. Immutable ownership (`ownerId`) and creation timestamps (`createdAt`, `connectedAt`, `addedAt`, `downloadedAt`) cannot be modified on update.
5. All writes require server timestamps (`request.time`) and exact allowed field sets via `hasAll` / `hasOnly` and `affectedKeys().hasOnly`.
6. Every document ID path variable is validated by `isValidId()` on single-document operations.

## Dirty Dozen Malicious Payloads (All Must Return PERMISSION_DENIED)
1. Cross-user profile read: user A calls `get('/users/userB')`.
2. Cross-user Telegram envelope read: user A calls `get('/users/userB/private/telegram')`.
3. Anonymous Telegram write: guest user creates `/users/guestUid/private/telegram`.
4. Plaintext Telegram session write: user writes `encryptedSession: "1BVtsOH..."` (missing `v1:iv:tag:ct` envelope).
5. Shadow field injection on profile create: adds `isAdmin: true`.
6. Identity spoofing on favorite create: sets `ownerId: "victimUid"` under own subcollection.
7. Oversized title injection on favorite: `title` > 200 characters.
8. Invalid ID poisoning: document ID containing spaces or > 128 characters.
9. Client-forged timestamp on progress update: `updatedAt` in the past instead of `request.time`.
10. Owner reassignment on profile update: modifies `ownerId` to another UID.
11. Invalid enum value: `theme: "hacker-neon"` or `source: "pirate-site"`.
12. Value poisoning on speed: `defaultSpeed: 999` or negative `positionSec: -50`.
