# Licensing

Memonix uses an open-core model.

- **Core: Apache License 2.0.** Everything in this repository is under the Apache License, Version 2.0
  ([LICENSE](./LICENSE)), **except** the files listed below.
- **Enterprise (`ee`) files: Memonix Commercial License.** The files listed below make up the workspace
  admin layer (invite policy, audit log, enforced skills, tool approval, workspace administration). The
  source is available so you can read and audit it. You may use them without a licence key in the
  **Community edition limits** (1 workspace, 10 users, basic admin). Beyond those limits, production
  use needs a licence key from https://memonix.dev/pricing.

> The full text of the Memonix Commercial License is not published yet (task MNX-083). Until it is,
> the `ee` files are provided for evaluation only.

## Files under the Memonix Commercial License

- `apps/server/src/auditLog.test.ts`
- `apps/server/src/services/auditLog.ts`
- `apps/server/src/services/invitePolicy.ts`
- `apps/server/src/services/workspaceAdmin.ts`
- `apps/server/src/workspaceAdmin.test.ts`
- `apps/web/src/components/WorkspaceAdminAuditTab.tsx`
- `apps/web/src/components/WorkspaceAdminContentTab.tsx`
- `apps/web/src/components/WorkspaceAdminPage.tsx`
- `apps/web/src/components/WorkspaceAdminSettingsTab.tsx`
- `apps/web/src/components/WorkspaceAdminTokensTab.tsx`
- `apps/web/src/components/WorkspaceAdminToolsTab.tsx`

The hosted service at memonix.dev also runs private code (billing, usage metering, analytics and
operations) that is not part of this repository and is not needed to self-host.
