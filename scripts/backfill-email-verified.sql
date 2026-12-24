-- One-off, run after `npm run db:push` has created users.email_verified_at and
-- invite_tokens.delivered_by_email:
--
--   psql -d dropdeploy -f scripts/backfill-email-verified.sql
--
-- Links stored before this change carry no record of whether they were emailed,
-- so this marks a link as emailed only when email_logs shows a sent email of the
-- same kind to that user's address within minutes of the link being made:
--   * kind: forgot-password and admin reset links last 1 hour ('reset' email),
--     invites last 7 days ('invite' email);
--   * time: a reset link is stored right after its email, an invite link right
--     before it (bulk invites send one at a time, so allow 15 minutes).
-- A link shown only on screen (e.g. a mentor's, while email was off) has no such
-- email and stays unmarked. email_logs keeps 90 days, so older accounts stay
-- unverified until they use "Forgot password" once.
--
-- Then a user counts as verified if they already set a password from a link
-- marked as emailed.
--
-- Safe to run more than once: rows already marked are left alone.
UPDATE "invite_tokens" t
SET "delivered_by_email" = true
FROM "users" u
WHERE u."id" = t."user_id"
  AND t."delivered_by_email" = false
  AND EXISTS (
    SELECT 1
    FROM "email_logs" l
    WHERE l."status" = 'sent'
      AND lower(l."recipient") = lower(u."email")
      AND l."kind" = CASE WHEN t."expires_at" - t."created_at" <= interval '2 hours' THEN 'reset' ELSE 'invite' END
      AND l."created_at" BETWEEN t."created_at" - interval '2 minutes' AND t."created_at" + interval '15 minutes'
  );

UPDATE "users" u
SET "email_verified_at" = v."first_used_at"
FROM (
  SELECT "user_id", min("used_at") AS "first_used_at"
  FROM "invite_tokens"
  WHERE "used_at" IS NOT NULL AND "delivered_by_email" = true
  GROUP BY "user_id"
) v
WHERE v."user_id" = u."id"
  AND u."email_verified_at" IS NULL;
