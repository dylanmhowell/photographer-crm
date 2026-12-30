/**
 * Allowlisted UI notice and error codes for redirect query params.
 * Prevents arbitrary spoofed banners via crafted `?notice=` or `?error=` links.
 */

export const NOTICE_MESSAGES = {
  saved: "Settings saved.",
  tax_settings_saved: "Sales tax settings saved.",
  invalid_tax_rate: "Please enter valid tax rates between 0% and 100% (up to 3 decimal places).",
  invalid_tax_preset: "Each tax preset needs a name and valid Service / Item rates (0–100%).",
  package_created: "Package created.",
  package_updated: "Package saved.",
  package_deleted: "Package deleted.",
  job_tax_updated: "Sales tax updated on this job.",
  job_tax_locked: "Sales tax cannot be changed after a payment has been completed.",
  studio_name_required: "Please enter a studio name.",
  invalid_timezone: "Please enter a valid IANA timezone (e.g. America/Denver).",
  invalid_logo_url: "Logo URL must be a valid public https:// URL.",
  invalid_website_url: "Website URL must be a valid public website address (e.g. https://yourstudio.com).",
  invalid_settings: "Please check your settings and try again.",
  signature_required: "Please type your full name to sign.",
  contract_signed: "Contract signed.",
  contract_already_signed: "Contract is already signed.",
  contract_empty: "Contract body is empty.",
  counter_signed: "Contract counter-signed.",
  already_counter_signed: "Contract is already counter-signed.",
  job_cancelled: "This job has been cancelled.",
  job_completed: "Job marked as completed.",
  job_marked_cancelled:
    "Job cancelled. Automations, signing, payments, and gallery sharing are now disabled.",
  job_reopened: "Job reopened.",
  job_deleted: "Job permanently deleted.",
  payment_not_found: "Payment not found.",
  payment_cancelled: "Payment was cancelled.",
  payment_received: "Payment received — thank you!",
  payment_error: "Unable to start PayPal checkout. Please try again or contact the studio.",
  payment_capture_failed: "Unable to verify your PayPal payment. Please contact the studio.",
  payment_missing_params: "Missing PayPal return parameters.",
  marked_paid: "Payment marked as paid.",
  questionnaire_submitted: "Questionnaire submitted — thank you!",
  questionnaire_already_submitted: "Questionnaire was already submitted.",
  questionnaire_invalid: "Please answer at least one questionnaire field.",
  signwell_not_configured: "E-sign is not configured.",
  signwell_no_document: "No SignWell document has been created for this job yet.",
  signwell_missing_contact_email: "Set a studio contact email in Settings first.",
  signwell_no_signing_link: "No SignWell signing link was found for your email.",
  signwell_open_failed: "Could not open the signing page. Please try again.",
  signwell_error: "E-sign error — try again or use typed-name signing.",
  signwell_received: "Thanks — your signature was received.",
  signwell_declined: "Contract signing was declined.",
  link_rotated: "Client portal link regenerated. Share the new link with your client.",
  portal_expiry_updated: "Client portal link expiration updated.",
  mfa_enabled: "Two-factor authentication is now enabled on your account.",
  mfa_disabled: "Two-factor authentication has been turned off.",
  mfa_recovery_regenerated: "New recovery codes generated. Save them in a safe place.",
  mfa_setup_cancelled: "Two-factor authentication setup cancelled.",
  password_changed: "Password changed. All other devices have been signed out.",
  password_changed_sign_in: "Password changed. Sign in with your new password.",
  password_reset_done: "Your password has been reset. Sign in with your new password.",
  session_revoked: "That device has been signed out.",
  other_sessions_revoked: "All other devices have been signed out.",
  turnstile_failed: "Please complete the verification check and try again.",
  proposal_emailed: "Proposal email sent to the client.",
  proposal_email_logged:
    "Proposal email logged (RESEND_API_KEY is not set, so no real email was sent).",
  proposal_email_failed:
    "Unable to send proposal email. Check your Resend settings and try again.",
  rate_limited: "Too many requests. Please wait a moment and try again.",
  client_created: "Client saved.",
  client_updated: "Client details updated.",
  client_deleted: "Client deleted.",
  template_created: "Template created.",
  template_saved: "Template saved.",
  template_deleted: "Template deleted.",
  template_duplicated: "Template duplicated.",
  template_reset: "Built-in template reset to default copy.",
  template_toggled: "Template status updated.",
  template_not_found: "Template not found.",
  template_system_delete_blocked:
    "Built-in templates cannot be deleted — pause them instead if you don't want them to send.",
  template_invalid: "Please check the template fields and try again.",
  template_subject_required: "Email templates require a subject line.",
  template_offset_invalid: "Days offset must be a whole number between 0 and 365.",
  template_sms_too_long: "SMS templates must be 1,600 characters or fewer.",
  proposal_template_created: "Proposal template created.",
  proposal_template_updated: "Proposal template updated.",
  proposal_template_duplicated: "Proposal template duplicated.",
  proposal_template_deleted: "Proposal template deleted.",
  proposal_saved:
    "Selection saved — review your personalized contract and payment schedule below.",
  proposal_package_required:
    "Please choose a package option before continuing.",
  proposal_selection_locked:
    "Your package selection is locked because the contract is signed or a payment was completed.",
  proposal_invalid_selection:
    "Please choose a valid package and add-ons from this proposal.",
  gallery_saved: "Gallery saved as draft (not yet visible to the client).",
  gallery_shared: "Gallery shared on the client portal and notification sent.",
  gallery_shared_no_notify: "Gallery published to the client portal.",
  gallery_resent: "Gallery notification re-sent to the client.",
  gallery_unshared: "Gallery hidden from the client portal.",
  gallery_removed: "Gallery removed from this job.",
  gallery_invalid_url: "Gallery URL must be a valid public https:// link.",
  gallery_invalid_cover_url: "Cover image URL must be a valid public https:// link.",
  gallery_invalid_date: "Please enter a valid gallery expiration date.",
  gallery_not_ready: "Add a gallery link before sharing with the client.",
  gallery_locked: "Complete your remaining balance to unlock your image gallery.",
  google_connected: "Google Calendar connected. Busy times will now block your booking availability.",
  google_disconnected: "Google Calendar disconnected.",
  google_not_configured: "Google Calendar OAuth is not configured (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).",
  google_oauth_failed: "Could not connect Google Calendar. Please try again.",
  calendar_settings_saved: "Calendar sync and sunset location settings saved.",
  invalid_ical_url: "Calendar iCal feed URLs must be valid public https:// links.",
  invalid_coordinates: "Please enter a valid latitude (-90 to 90) and longitude (-180 to 180).",
  booking_type_created: "Booking type created.",
  booking_type_saved: "Booking type updated.",
  booking_type_deleted: "Booking type deleted.",
  booking_type_toggled: "Booking type status updated.",
  booking_type_invalid: "Please check the booking type name, times, and schedule rules.",
  booking_type_slug_taken: "Another booking type already uses that URL slug.",
  booking_confirmed: "Booking confirmed and confirmation email sent.",
  booking_cancelled: "Booking cancelled.",
  booking_not_found: "Booking not found.",
  booking_slot_unavailable: "That time slot is no longer available. Please choose another time.",
  booking_invalid: "Please enter your name, a valid email address, and choose an available time.",
  call_invite_sent: "Proposed call times emailed to the client.",
  call_invite_logged: "Proposed call times saved (RESEND_API_KEY is not set, so no real email was sent).",
  call_invite_invalid: "Please choose 1 to 3 open time slots to propose.",
  call_invite_failed: "Unable to send proposed call times. Please try again.",
  inquiry_created: "Inquiry added — your reply is drafted below. Review it and hit send.",
  inquiry_sent: "Reply emailed with your call times.",
  inquiry_sent_sms: "Reply emailed and follow-up text sent.",
  inquiry_sent_sms_queued:
    "Reply emailed. The follow-up text will go out tomorrow unless they book a call first.",
  inquiry_sent_sms_manual:
    "Reply emailed. Twilio isn't set up, so use “Text from my phone” below to send the follow-up.",
  inquiry_sent_sms_failed:
    "Reply emailed, but the follow-up text failed. Use “Text from my phone” below instead.",
  inquiry_logged:
    "Reply saved (RESEND_API_KEY is not set, so no real email was sent).",
  inquiry_send_failed: "Unable to send the reply. Check your Resend settings and try again.",
  inquiry_slots_required: "Choose 1 to 3 call times to include in the reply.",
  inquiry_reply_required: "The reply needs a subject and a message.",
  inquiry_draft_saved: "Draft saved.",
  inquiry_draft_regenerated: "Draft rebuilt with fresh availability.",
  inquiry_updated: "Inquiry updated.",
  inquiry_sms_marked: "Marked the follow-up text as sent.",
  inquiry_sms_cancelled: "Scheduled follow-up text cancelled.",
  inquiry_deleted: "Inquiry deleted.",
} as const;

export type NoticeCode = keyof typeof NOTICE_MESSAGES;

export const ERROR_MESSAGES = {
  invalid_credentials: "Invalid email or password.",
  signup_closed:
    "Account registration is closed on this studio instance. Sign in with the studio owner account.",
  signup_failed: "Could not create account. Please check your details and try again.",
  rate_limited: "Too many attempts. Please wait a few minutes and try again.",
  missing_fields: "Please fill out all required fields.",
  invalid_date: "Please choose a valid event date.",
  invalid_amount: "Please enter a valid non-negative package total.",
  invalid_tax_rate: "Please enter valid tax rates between 0% and 100% (up to 3 decimal places).",
  package_not_found: "Package not found.",
  invalid_package: "Please check the package name, price, tax settings, and payment rules.",
  package_save_failed: "Could not save package. Please try again.",
  job_create_failed: "Could not create job. Please check your inputs and try again.",
  job_delete_confirm_required:
    "To delete a paid or signed job, check the warning box and type DELETE to confirm.",
  job_invalid_action: "That action isn't available for this job's current status.",
  invalid_client: "Please enter a valid name and email address.",
  client_create_failed: "Could not save client. Please check your inputs and try again.",
  client_update_failed: "Could not update client. Please check your inputs and try again.",
  client_has_jobs: "Cannot delete a client who has existing jobs.",
  client_not_found: "Client not found.",
  proposal_template_not_found: "Proposal template not found.",
  invalid_proposal_template:
    "Please check the template title, options, and add-ons and try again.",
  proposal_options_required:
    "Add at least one required package option to this proposal template.",
  invalid_payment_schedule:
    "Please enter valid retainer and final balance terms.",
  proposal_template_save_failed:
    "Could not save proposal template. Please try again.",
  unauthorized_workspace:
    "This account does not have access to this studio instance.",
  invalid_inquiry: "Please enter a name and a valid email address.",
  demo_disabled: "Demo login is not enabled on this instance.",
  demo_login_failed:
    "Could not sign in to the demo workspace. Please check DEMO_EMAIL and DEMO_PASSWORD.",
  mfa_invalid_code: "Invalid authenticator or recovery code. Please try again.",
  mfa_demo_blocked: "Two-factor authentication cannot be enabled on the shared demo account.",
  turnstile_failed: "Please complete the human verification check and try again.",
  account_demo_blocked:
    "Password and session settings are disabled for the shared demo account.",
  password_invalid_length: "Your new password must be between 8 and 128 characters.",
  password_mismatch: "The new passwords don't match.",
  password_unchanged: "Choose a new password that is different from your current one.",
  password_current_incorrect: "Your current password is incorrect.",
  password_not_set: "This account has no password yet. Use “Forgot password” to set one.",
  password_change_failed: "Could not change your password. Please try again.",
  reset_email_invalid: "Please enter a valid email address.",
  reset_code_invalid: "That code is invalid or has expired. Check the code or request a new one.",
  reset_code_locked: "Too many incorrect codes. Request a new code to continue.",
  reset_expired: "Your reset request expired. Enter your email to get a new code.",
  reset_unavailable: "Password reset is temporarily unavailable. Please try again shortly.",
  session_not_found: "That session has already ended.",
  session_revoke_failed: "Could not sign out that session. Please try again.",
  sessions_reauth_required: "Sign in again to manage individual sessions.",
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export function resolveNotice(code: string | null): string | null {
  if (!code) return null;
  return Object.prototype.hasOwnProperty.call(NOTICE_MESSAGES, code)
    ? NOTICE_MESSAGES[code as NoticeCode]
    : null;
}

export function resolveError(code: string | null): string | null {
  if (!code) return null;
  return Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, code)
    ? ERROR_MESSAGES[code as ErrorCode]
    : null;
}
