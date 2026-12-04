# C2 effective append #366
Base 0f5c83b27ee50654a7448c12cb55ff15e3ad753a. Derive evidence from verified active amendment state rather than raw historical rows. Original batch sequence remains immutable. No new alcohol while imported daily aggregate overlaps, no alcohol against active explicit none. Retraction permits new safe append. Review HMAC binds atomic source/original/event snapshot; D1 write asserts same event JSON plus existing source/session checks. Durable receipt and no fake time. Local only; no release.

Read consistency source fix b1667dbb169d7f52f2f55a0342badd64d014cab3 included (structural test fixture only). Mutation fault injection targets write batch, not the read-only snapshot.
