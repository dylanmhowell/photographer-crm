# Contributing to Simple CRM

Welcome. This project is built by photographers (and friends of photographers) who want a simple booking CRM without expensive studio software.

You do **not** need to be a professional developer to help. Clear bug reports, better docs, and small UI fixes are as valuable as big features.

## Our collaboration style

- **`main` is protected by process.** We don’t push fixes straight to `main`. Every change goes through a **pull request (PR)** so we can review it and roll it back if needed.
- **Small PRs beat giant PRs.** One idea per PR is easier to understand and safer to merge.
- **Be kind.** Many of us are learning in public. Assume good intent; teach, don’t dunk.
- **Ask early.** Stuck for more than 30 minutes? Open a draft PR or an issue and ask. Screenshots help a lot.

## Ways you can contribute (pick one)

| Kind of help | Good first steps |
|--------------|------------------|
| **Report a bug** | Open a [GitHub Issue](https://github.com/dylanmhowell/photographer-crm/issues) with what you expected, what happened, and a screenshot |
| **Suggest a feature** | Open an issue describing the photographer workflow (who, when, why) — not just “add X” |
| **Improve docs** | Typos, clearer setup steps, “I got stuck here” notes |
| **Fix something small** | Labels, copy, calendar quirks, form validation |
| **Build a feature** | Comment on an issue first so we don’t duplicate work |

If you’re unsure where to start, open an issue titled **“Looking for a first contribution”** and say what you’re comfortable with (docs, UI, payments, etc.).

## Ground rules for changes

1. **Talk before large work.** For anything bigger than a typo or tiny bugfix, open or comment on an issue first.
2. **Match the product.** Simple CRM stays focused: leads → proposal → contract → payment → calendar → reminders. See [PRODUCT.md](./PRODUCT.md).
3. **Don’t commit secrets.** Never put `.env`, `.env.local`, API keys, or passwords in a PR.
4. **Keep photographer defaults.** Weddings, portraits, retainers, and plain language in the UI.
5. **One PR = one story.** “Fix calendar label” and “Add Stripe” should be separate PRs.

## The pull request process (step by step)

You can use **GitHub’s website** for a lot of this. Command-line steps are optional extras.

### 1. Fork the repo

1. Open https://github.com/dylanmhowell/photographer-crm  
2. Click **Fork** (top right) → create a fork under your account  

### 2. Get the code on your computer

**Option A — GitHub Desktop** (friendly if you’re new to git):  
Install [GitHub Desktop](https://desktop.github.com/), then **File → Clone repository** → pick your fork.

**Option B — command line:**

```bash
git clone https://github.com/YOUR_USERNAME/photographer-crm.git
cd photographer-crm
git remote add upstream https://github.com/dylanmhowell/photographer-crm.git
```

### 3. Create a branch from `main`

Always start from an up-to-date `main`:

```bash
git checkout main
git pull upstream main
git checkout -b fix/short-description
```

Branch name ideas:

- `fix/calendar-open-day-color`
- `docs/clarify-paypal-setup`
- `feature/email-proposal-button`

### 4. Make your change and test it

- Prefer running the app locally (`npm install`, then follow [README.md](./README.md)).
- If you can’t run the full stack yet, say so in the PR — docs-only and copy fixes are still welcome.
- Click through the flow you touched (e.g. create a job → open client link).

Every pull request runs automated checks. You can run the same ones locally without any secrets:

```bash
npm test
npm run check
npm run build
```

If you change `src/db/schema.ts`, also run `npm run db:generate` and commit the new files in `drizzle/`.

### 5. Commit and push to *your* fork

```bash
git add .
git commit -m "Fix calendar legend wording for open dates"
git push -u origin HEAD
```

Write commit messages like a short note to future-you: **what** changed and **why**.

### 6. Open a pull request

1. On GitHub, open your fork — you should see a banner to **Compare & pull request**  
2. Base repo: `dylanmhowell/photographer-crm`  
3. Base branch: **`main`**  
4. Compare branch: your branch  
5. Fill in the PR template (below)  
6. Click **Create pull request**

That’s it. Maintainers will review, may ask for small tweaks, then merge.

### 7. After merge

- You can delete your branch on GitHub.  
- To start something new: update `main` from upstream and create a new branch.

## Pull request checklist (copy into your PR)

```markdown
## What changed
- …

## Why (photographer / user benefit)
- …

## How to test
- [ ] Steps a reviewer can follow
- [ ] Screenshots (if UI changed)

## Notes
- Anything you couldn’t test (Neon, PayPal, Twilio, etc.)
```

## Review expectations

- Reviews may take a few days — we’re photographers with day jobs.  
- Feedback is about the **code/docs**, not you.  
- If a PR goes stale, we’ll ping once; feel free to ping us too.  
- We may ask you to split a large PR into smaller ones.

## Rolling back

Because we use PRs, a bad merge can usually be reverted with GitHub’s **Revert** on the merge commit. That’s why we avoid direct pushes to `main`.

## Code of conduct

Please read [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md). Harassment and bad-faith behavior aren’t welcome. Report concerns to the maintainers via GitHub or the contact listed there.

## License

By contributing, you agree your contributions are licensed under the same [MIT License](./LICENSE) as the project.

Thank you for helping make studio software less painful for working photographers.
