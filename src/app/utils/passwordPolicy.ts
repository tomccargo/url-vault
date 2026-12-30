import { MIN_PASSWORD_LENGTH } from '../../shared/constants'

/** Returns an error text when `password` is too short, else `null`. */
export function passwordPolicyError(password: string): string | null {
  return password.length < MIN_PASSWORD_LENGTH
    ? `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`
    : null
}
