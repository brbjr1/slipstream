# Pull request text: "Give nobody admin rights from a shared TV"

Kept here for reference; not offered to the main project (Bruce, 2026-12-27). The fix is in this branch, too.

## Pull request

**Title:** Give nobody admin rights from a shared TV

A shared TV never acts with admin rights, but on an admin's profile it could still pass them on:

- **Approving a device.** It could approve a new device as that admin's own, and that device then had full admin rights.
- **Setting a first PIN.** On an admin profile without a PIN, it could set one without being asked for the
  password. That PIN then replaces the password when a browser switches to the admin.

Both now answer 403. Approving another shared TV still works, because that one has no admin rights either.
Admins on their own phone or browser see no change, and the TV app offers neither action.

The new test in `household.test.ts` tries both routes and fails without either fix.
