export function getAdminIds(env) {
  const values = [env.OWNER_ID, env.ADMIN_IDS, env.ADMIN_IDS_EXTRA]
    .filter(Boolean)
    .flatMap(value => String(value).split(","))
    .map(value => value.trim())
    .filter(value => /^\d+$/.test(value));
  return [...new Set(values)];
}

export function isOwner(userId, env) {
  return getAdminIds(env).includes(String(userId));
}
