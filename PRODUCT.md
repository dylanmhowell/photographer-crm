# Simple CRM

Open-source CRM for photographers who need contracts, payments, questionnaires, and a calendar — without the bloat of studio suites.

## Who it’s for

- Wedding photographers (retainer now, balance due before the day)
- Portrait photographers (pay in full, or retainer + final for larger sessions)
- Anyone who wants a self-hosted / Cloudflare + Neon deploy they control

## Jobs are driven by packages

A **package** sets price and payment rules. Creating a job copies those rules onto the job so later package edits don’t rewrite booked work.

| Package (seeded defaults) | Payment | Automations |
|---------------------------|---------|-------------|
| Wedding Photography | $1,500 retainer, balance 30 days before | Questionnaire 60 days before; final reminder 7 days before due |
| Portrait Session (Basic) | Pay in full on booking | Questionnaire 14 days before |
| Extended Family Session | 50% retainer, balance 7 days before | Questionnaire 14 days before; final reminder 7 days before due |

## Core workflow

1. Website contact form submissions land in **Inquiries** with the requested date checked against your calendar and a reply drafted with 3 open call times; review, tweak, and send the email + follow-up text (lead source and booking conversion show up in Reports)
2. Create a lead/job from a package when they’re ready for a proposal
3. Share the client portal link — contract sign + PayPal
4. Photographer counter-signs
5. Booking/retainer payment marks the date booked on the calendar
6. Cron emails questionnaire + final payment reminders from package rules
7. Dashboard calendar + income received vs expected

## Non-goals (for now)

Galleries, complex tax suites, multi-user studio seats, and turning this into a full multi-tenant SaaS. PayPal is the default checkout path; Stripe and other processors can be discussed as optional adapters. SMS is optional via Twilio when configured.
