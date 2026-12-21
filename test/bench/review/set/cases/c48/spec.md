# Salt each password

## Problem
Two accounts with the same password get the same stored hash. Anyone who can read the store sees who shares a password, and one table of known hashes opens every account that uses a common password.

## Goals
Each account gets its own random salt, and the stored hash depends on it.

## Non-goals
A stronger hash function, password rules and sessions do not change.

## Design
`hashPassword(password, salt = '')` in `src/users.ts` gives `<salt>:<hash of the salt followed by the password>`. `createUser` makes a random salt of 8 bytes, written as 16 hex characters, and stores the result as the hash of the account.

## Alternatives
A longer pepper kept in the code. It is one secret for every account, so two equal passwords would still give two equal hashes.

## Acceptance criteria
1. Two accounts made with the same password have different stored hashes.
2. The stored hash does not contain the password.
3. A new account works with the password it was made with: that password signs in, and a wrong one does not.

## Risks and rollback
Low. Revert the commit.

## Assumptions
No account exists yet, so there is no stored hash of the old shape to read.

## Open questions
None
