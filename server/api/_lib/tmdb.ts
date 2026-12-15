import process from 'node:process'
import { TMDB } from 'tmdb-ts'

export const tmdb = new TMDB(
  process.env.TMDB_ACCESS_TOKEN!,
  // Workers' fetch throws on illegal invocation when called unbound as a method.
  { fetch: (...args) => globalThis.fetch(...args) },
)
