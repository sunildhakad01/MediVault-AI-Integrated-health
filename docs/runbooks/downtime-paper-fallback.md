# Runbook — downtime and paper fallback

When MediVault is unavailable or must be taken down, care continues on paper and is entered into
MediVault afterwards (brief Phase 12.8; Audit §18, NABH AAC.2.e). Each pilot hospital adapts the
forms and names the people responsible before go-live.

## Before any pilot (one-off)

- Print and keep at every registration desk, ward and OPD room: patient registration form,
  OPD encounter sheet (complaint, history, examination, assessment, plan), prescription pad with
  the hospital's letterhead and the prescriber's registration number, vitals chart, nursing
  notes, medication administration record, lab requisition, consent form, bed register.
- A **downtime box** at each location: the forms, pens, the downtime log (below), a printed list
  of today's appointments and admitted patients (printed each morning by the shift lead from
  the reception board), and this runbook.
- Allergies matter most on paper: write them at the top of every encounter sheet and
  prescription; ask the patient, because the record cannot be checked.

## Declaring downtime

- **Unplanned:** the on-call engineer (SEV1/SEV2, [incident-response.md](incident-response.md))
  or the hospital's IT lead declares it and informs the hospital liaison; the liaison tells the
  medical superintendent and each department in charge.
- **Planned:** announce at least 48 h ahead (in-app announcement + e-mail to hospital admins);
  pick the quietest hours; print the appointment and admission lists just before.

## During downtime

- Every patient seen gets a downtime number (`DT-<date>-<counter>`) written on every paper form.
- Prescribe on the pad; the pharmacist dispenses from the paper prescription and records it in
  the paper dispensing log. No automated interaction or allergy checks are available — the
  prescriber and pharmacist check by hand.
- Results from the lab go out on paper and are filed with the patient's sheet.
- Emergency care never waits for the system.
- The downtime log records: start time, who declared it, each patient's downtime number, and the
  end time.

## After downtime (back-entry)

1. Confirm the system is healthy (`/health/ready`; the incident lead says "resume").
2. Within 24 h, staff enter each paper record into the patient's chart:
   - registration first, matching existing patients (the duplicate warning helps);
   - encounters entered as new encounters with the **actual date and time of care** and a note
     "entered after downtime from paper record DT-…";
   - prescriptions recorded as issued (they were already dispensed) — not re-sent to the pharmacy;
   - results attached to the right order.
3. Scan the paper forms into the patient's documents and keep the originals as the hospital's
   records policy requires.
4. The shift lead reconciles the downtime log against what was entered and signs it off; the
   hospital liaison reports any record that could not be entered.
5. Post-incident review as in [incident-response.md](incident-response.md).
