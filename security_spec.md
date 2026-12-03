# Firestore Security Specification

## 1. Data Invariants
- `/developers/{userId}` belongs strictly to the authenticated, email-verified user whose `request.auth.uid == userId`; PII (`email`) is isolated from public reads and `list` queries are denied.
- `/apps/{appId}` stores ONLY public catalog metadata (never PII like `ownerEmail`); anyone may `get` or `list` published apps so permanent `?app=APP_ID` and `?s=CODE` links work for unauthenticated visitors across devices.
- Creating `/apps/{appId}` requires an authenticated, email-verified user whose `request.auth.uid == ownerUid`. Updating metadata or deleting `/apps/{appId}` requires either the app owner (`request.auth.uid == ownerUid`) or the verified store administrator (`mahmoudomran324@gmail.com` with `email_verified == true`). `id`, `ownerUid`, and `createdAt` are immutable after creation; `createdAt` and `updatedAt` must equal `request.time`.
- Authenticated, email-verified reviewers may increment aggregate review counters (`averageRating`, `reviewCount == existing().reviewCount + 1`, `ratingDistribution`, `updatedAt == request.time`) on `/apps/{appId}` when submitting a review while all other app fields remain untouched.
- `/apps/{appId}/reviews/{reviewId}` requires an existing parent `/apps/{appId}` (`exists(...)`), authenticated `authorUid == request.auth.uid`, valid rating (`1..5`), and `createdAt == request.time`.
- `/apps/{appId}/versions/{versionId}` stores immutable release history records for an existing parent `/apps/{appId}`; anyone may `get` or `list` version history, while `create` and `delete` require verified ownership (`parent.ownerUid == request.auth.uid`) or verified admin (`mahmoudomran324@gmail.com` with `email_verified == true`), and `releasedAt == request.time`.
- `/shortLinks/{code}` stores short link mappings (`code` 4..32 chars) pointing to an existing `/apps/{appId}` (`exists(...)`) plus compressed public app icon/preview metadata. Anyone may `get` a specific short code; `list` is restricted strictly to `resource.data.ownerUid == request.auth.uid` or verified admin; writes require email-verified ownership or admin and server timestamps (`request.time`).

## 2. Adversarial Payloads ("Dirty Dozen")
1. Unauthenticated `get` on `/developers/uid1` -> `PERMISSION_DENIED`
2. Authenticated `list` query on `/developers` -> `PERMISSION_DENIED`
3. Unauthenticated `create` on `/apps/app-123` -> `PERMISSION_DENIED`
4. Identity spoofing (`ownerUid: "other"`) on `create` `/apps/app-123` -> `PERMISSION_DENIED`
5. Shadow field injection (`ownerEmail` or `isAdmin: true`) on `create` `/apps/app-123` -> `PERMISSION_DENIED`
6. Cross-owner `update` or `delete` on `/apps/app-123` by non-owner/non-admin -> `PERMISSION_DENIED`
7. Spoofed admin email with `email_verified: false` attempting admin update/delete -> `PERMISSION_DENIED`
8. Mutating immutable `ownerUid` or `createdAt` on `update` `/apps/app-123` -> `PERMISSION_DENIED`
9. Client-forged timestamp (`updatedAt != request.time`) on `/apps/app-123` -> `PERMISSION_DENIED`
10. Non-HTTPS `externalApkUrl` (`javascript:alert(1)` or `http://...`) on `/apps/app-123` -> `PERMISSION_DENIED`
11. Oversized `screenshots` array (> 8) or oversized string (`name` > 120) -> `PERMISSION_DENIED`
12. Orphaned review on nonexistent `/apps/missing-id/reviews/rev-1` -> `PERMISSION_DENIED`
13. Arbitrary `reviewCount` inflation (`reviewCount: 999` instead of `+1`) by non-owner reviewer -> `PERMISSION_DENIED`
14. Invalid path variable ID (`../bad-id`) -> `PERMISSION_DENIED`
15. Orphaned short link creation on nonexistent `/apps/missing-id` or unauthenticated `list` on `/shortLinks` -> `PERMISSION_DENIED`
16. Non-owner attempting `create` or `delete` on `/apps/app-123/versions/v-1`, or forged `releasedAt != request.time` -> `PERMISSION_DENIED`
