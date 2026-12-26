/** Both values are deliberately public. Do not fall back to reviewer or wallet settings. */
export interface PublicContactEnv {
  readonly PUBLIC_OPERATOR_NAME?: string;
  readonly PUBLIC_CONTACT_EMAIL?: string;
}

export function publicContact(env: PublicContactEnv) {
  const name = env.PUBLIC_OPERATOR_NAME;
  const email = env.PUBLIC_CONTACT_EMAIL;
  if (
    typeof name !== "string" ||
    !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,'’&()-]{0,99}$/u.test(name) ||
    typeof email !== "string" ||
    email.length > 254 ||
    !/^[a-z0-9_+.-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(email)
  )
    return null;
  return { name, email };
}
