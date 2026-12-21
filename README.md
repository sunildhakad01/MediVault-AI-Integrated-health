<div align="center">

# MediVault

**Patient-controlled health records with an AI clinical assistant for Indian healthcare.**

MediVault brings a patient's scattered medical history into one secure place, lets the patient decide who can see it, and gives doctors an AI assistant that reads that history and flags risks before they prescribe.

![Next.js](https://img.shields.io/badge/Next.js-13-000000?logo=nextdotjs&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-Express-339933?logo=nodedotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-DC382D?logo=redis&logoColor=white)
![Hyperledger Fabric](https://img.shields.io/badge/Hyperledger-Fabric-2F3134?logo=hyperledger&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

[Overview](#overview) · [Features](#features) · [AI-Vaidya](#ai-vaidya-clinical-assistant) · [Architecture](#architecture) · [Getting started](#getting-started) · [Project structure](#project-structure)

</div>

---

## Overview

In India, a patient's medical history is spread across prescriptions, lab reports and hospital files that rarely travel with them. Doctors, especially in small clinics, often treat patients with only part of the picture, which leads to repeated tests and missed drug interactions.

MediVault solves this in three ways:

1. **One record per patient.** Prescriptions, lab reports, diagnoses and visits from every provider are stored in one place.
2. **The patient controls access.** Doctors and labs see records only after the patient grants consent, and the patient can revoke it at any time. Every grant, access and revocation is recorded on a tamper-evident ledger.
3. **AI support at the point of care.** AI-Vaidya summarises the history the doctor is allowed to see, explains lab values and checks new prescriptions for drug clashes before they are signed.

## Features

### Patient portal (MyHealth)
- View the complete medical history: prescriptions, lab reports, visits and diagnoses
- Upload old records and reports
- Grant, limit or revoke a doctor's or lab's access to records
- See who accessed which records, and when
- Ask AI-Vaidya to explain a report in simple Hindi or English

### Doctor portal (Clinical)
- Request access to a patient's records; view them once consent is given
- AI-generated summary of the patient's history before the consultation
- Write digital prescriptions with automatic **drug-clash checks**
- Flags for abnormal lab values and relevant past conditions

### Lab portal (Diagnostics)
- Upload test results directly to the patient's record
- Manage test orders from doctors

### Admin portal
- Manage hospitals, clinics, doctors and labs
- Verify and onboard providers
- Monitor platform activity and audit logs

## AI-Vaidya: clinical assistant

AI-Vaidya is MediVault's AI assistant for doctors and patients. It only works on records the patient has allowed the user to see.

| Capability | What it does |
|---|---|
| **History summary** | Turns a long, scattered record into a short clinical summary: conditions, current medicines, allergies, recent tests |
| **Drug-clash check** | Checks a new prescription against the patient's current medicines and allergies, and warns the doctor before signing |
