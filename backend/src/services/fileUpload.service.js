const axios = require('axios');
const FormData = require('form-data');
const path = require('path');

const PINATA_GATEWAY = process.env.PINATA_GATEWAY || 'https://gateway.pinata.cloud';

// File type and size limits
const MEDICAL_DOC_ALLOWED_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
const PHOTO_ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_DOC_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_PHOTO_SIZE = 2 * 1024 * 1024; // 2MB

/**
 * Validate file before upload
 */
function validateFile(file, type = 'document') {
  const allowedTypes = type === 'photo' ? PHOTO_ALLOWED_TYPES : MEDICAL_DOC_ALLOWED_TYPES;
  const maxSize = type === 'photo' ? MAX_PHOTO_SIZE : MAX_DOC_SIZE;

  if (!allowedTypes.includes(file.mimetype)) {
    throw new Error(`Invalid file type. Allowed: ${allowedTypes.join(', ')}`);
  }
  if (file.size > maxSize) {
    throw new Error(`File too large. Max size: ${maxSize / (1024 * 1024)}MB`);
  }
  return true;
}

// Uploads to public IPFS are disabled (B-25 containment): documents were stored
// unencrypted on a public network. The encrypted PostgreSQL file store replaces
// this in Phase 6; until then every upload fails with 503 UPLOAD_UNAVAILABLE.
const uploadsDisabled = () => {
  const err = new Error('Document upload is being upgraded and is temporarily unavailable.');
  err.statusCode = 503;
  err.code = 'UPLOAD_UNAVAILABLE';
  throw err;
};

async function uploadMedicalDocument() { uploadsDisabled(); }
async function uploadProfilePhoto() { uploadsDisabled(); }
async function uploadJSON() { uploadsDisabled(); }

/**
 * Read a legacy document from the public gateway (no credential needed).
 */
async function getFromIPFS(cid) {
  const response = await axios.get(`${PINATA_GATEWAY}/ipfs/${cid}`, {
    timeout: 15000,
    responseType: 'arraybuffer'
  });
  return Buffer.from(response.data);
}

module.exports = {
  validateFile,
  uploadMedicalDocument,
  uploadProfilePhoto,
  uploadJSON,
  getFromIPFS,
  PINATA_GATEWAY,
  MAX_DOC_SIZE,
  MAX_PHOTO_SIZE
};
