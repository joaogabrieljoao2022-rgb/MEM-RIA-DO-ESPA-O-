# Security Specification — Space Memory Firestore Rules

## 1. Data Invariants
1. Every document under `/users/{userId}/**` is strictly isolated to the authenticated, email-verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`).
2. Every document ID (`userId`, `spaceId`, `messageId`, `imageId`, `feedbackId`) must match `^[a-zA-Z0-9_\-]+$` and be at most 128 characters.
3. No unvalidated/shadow fields are permitted (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update).
4. `ownerId` and `createdAt` are immutable once created; timestamps must equal `request.time`.
5. No base64 binary image payloads are stored in Firestore (`GeneratedImageMeta` enforces bounded metadata strings only).

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read/write to `/users/u1/messages/m1`.
2. Unverified email (`email_verified: false`) creating `/users/u1`.
3. Cross-user access: `auth.uid == "u2"` reading or listing `/users/u1/messages`.
4. Identity spoofing: `auth.uid == "u1"` creating `/users/u1/spaces/s1` with `ownerId: "u2"`.
5. Shadow field injection: `auth.uid == "u1"` creating `/users/u1` with extra `isAdmin: true`.
6. Resource poisoning: creating a message with `text` > 4000 characters or ID > 128 characters.
7. Invalid ID pattern: creating `/users/u1/spaces/bad$id` with invalid characters.
8. Client timestamp forgery: creating a message with `createdAt` different from `request.time`.
9. Immutable field mutation: updating `ownerId` or `createdAt` on an existing message.
10. Invalid enum value: setting `feedback: "super"` on a message update.
11. Unbounded update keys: updating `text` or `sender` during a feedback update action.
12. Query scraping: `list` on `/users/u1/messages` by a non-owner user.
