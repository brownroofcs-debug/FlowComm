# Flow Comm — Project & Handover Overview

**Flow Comm** is a cloud-hosted, white-label, multi-tenant AI voice campaign, inbound routing, and analytics platform engineered with security-by-design and modular voice engine adapters.

## Core Capabilities Implemented
1. **Multi-Tenant White-Label Workspace**: Tenant-specific branding (`--brand-primary`), light/dark mode (`Calm Enterprise Intelligence`), IST (`Asia/Kolkata`) timezone formatting, `DD MMM YYYY` dates, and traditional INR lakh grouping (`Rs 1,25,000`).
2. **Hard White-Label Isolation**: External voice providers (`Claritel`, `Voxket`, `Aurexion`, `Sarvam`, `Murf`, `OpenAI`) exist strictly server-side and inside the Super Admin `Platform Admin -> Partners & Native Engine` screen.
3. **Authentication, TOTP 2FA & RBAC**: Firebase Google Sign-In (`firebase-admin` server verification), RFC 6238 TOTP 2FA authenticator app setup, session version revocation ("Sign Out Everywhere"), audited tenant impersonation, and granular per-user permission overrides.
4. **Native Voicebot + Partner Adapters**: Unified `VoiceProviderAdapter` supporting modular per-project STT/LLM/TTS driver routing (Gemini, OpenAI, Sarvam, Murf), Claritel adapter with HMAC webhook verification & sandbox harness, and Voxket/Aurexion stubs.
5. **Campaigns, Leads & Billing**: Batch CSV ingestion with E.164 (`+91`) normalization, HMAC deduplication, DND/opt-out suppression, `<60s` `controlEpoch` campaign pause/stop propagation, ordered disposition evaluation, WhatsApp/SMS follow-ups, per-second INR billing (`Rs 3.30/min = Rs 0.055/sec`) + separate 18% GST, and branded 2-sheet `.xlsx`, `.csv`, and `.pdf` exports.
