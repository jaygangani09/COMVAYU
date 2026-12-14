# COMVAYU

Open index.html in a modern browser. Use the same browser profile and file location for subsequent sessions. No install or store credentials required. Run node test.cjs for simulated DOM smoke tests.

## First workflow

1. Add a product per SKU and marketplace. Enter per-unit prices, cost and fees in INR. After costs subtracts only those two inputs from price. Include all relevant charges before interpreting it.
2. Record comparable offers with dates, sources and attributes. Add new dated keyword observations to retain previous rankings.
3. Edit the product to prepare a template and copy a prompt for an external AI tool. Review facts before saving. Image studio prepares requests only.
4. Review category, positive price, attributes, title and description. Completeness is an internal checklist. Check current channel policies separately. Assign follow-up work in Tasks.
5. Use Overview to compare daily quality snapshots. Each missing check deducts ten points. Prior records migrate on the same browser origin. Fresh workspaces include illustrative sample records. Use Backup & settings to export JSON before clearing the workspace. Clearing removes all active records including edits. Reports exports filtered CSV snapshots, not restorable backups.

## Scope and next milestones

The ecommerce plan describes a broader operating system. The second workflow prioritizes human-reviewed drafts. This first slice uses manual evidence and never contacts a marketplace. Browser storage is device-specific, unencrypted and may be cleared. Use sample or non-sensitive records only. Avoid simultaneous tabs.

Next build authenticated workspace storage with tenant isolation, audit history and tested backup restoration. Then add approved report imports and reconcile fees, returns and settlements before expanding into inventory, ads and supplier reporting. Keep competitor estimates separate from observed data. Add opt-in AI generation with source references, versioned marketplace checks and explicit review. Live publishing stays out of scope.

## GitHub Actions

- [Dashboard CI](../../actions/workflows/ci.yml) runs the Node 24 smoke tests on pull requests, pushes to main and manual runs. Successful main pushes and manual runs retain a downloadable dashboard for seven days.
- Dependabot checks the workflow actions every Monday and groups version updates for review. It does not merge changes.
- [Deploy dashboard to GitHub Pages](../../actions/workflows/pages.yml) is manual. Before publishing, confirm site visibility and Pages availability in Settings → Pages and choose GitHub Actions as the source. Select main, check the publish box and run the workflow. It retests and deploys only the packaged index.html. Browser records stay on their original device and origin.
