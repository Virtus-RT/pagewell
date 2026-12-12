import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { account, user } from "../db/schema";
import { newId } from "./id";

/**
 * Idempotently provisions the dedicated App Store Review credential account
 * when REVIEW_ACCOUNT_EMAIL and REVIEW_ACCOUNT_PASSWORD are configured.
 * Public email/password registration remains disabled (`disableSignUp: true`).
 */
export async function ensureReviewAccount(emailRaw: string, password: string): Promise<string> {
  const email = emailRaw.trim().toLowerCase();
  const passwordHash = await hashPassword(password);
  const now = new Date();

  const existing = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email))
    .limit(1);

  const existingUser = existing[0];
  let userId: string;
  if (existingUser) {
    userId = existingUser.id;
    await db.update(user).set({ emailVerified: true, updatedAt: now }).where(eq(user.id, userId));
  } else {
    userId = newId("usr");
    await db.insert(user).values({
      id: userId,
      name: "App Review",
      email,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
  }

  const cred = await db
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "credential")))
    .limit(1);

  const existingCred = cred[0];
  if (existingCred) {
    await db
      .update(account)
      .set({ password: passwordHash, updatedAt: now })
      .where(eq(account.id, existingCred.id));
  } else {
    await db.insert(account).values({
      id: newId("acc"),
      accountId: userId,
      providerId: "credential",
      userId,
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });
  }

  return userId;
}
