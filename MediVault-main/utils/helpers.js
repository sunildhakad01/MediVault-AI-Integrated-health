// Formatting helpers shared by the web app.

/**
 * Safely convert BigInt to Number for JavaScript operations
 * @param {BigInt|Number|String} value - The value to convert
 * @returns {Number} - Converted number
 */
export const safeNumberConversion = (value) => {
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (typeof value === "string") {
    return parseInt(value, 10);
  }
  return value || 0;
};

/**
 * Truncate address for display
 * @param {String} address - Ethereum address
 * @param {Number} startChars - Characters to show at start
 * @param {Number} endChars - Characters to show at end
 * @returns {String} - Truncated address
 */
export const truncateAddress = (address, startChars = 6, endChars = 4) => {
  if (!address) return "";
  if (address.length <= startChars + endChars) return address;

  return `${address.slice(0, startChars)}...${address.slice(-endChars)}`;
};

/**
 * Format an ISO/YYYY-MM-DD date string to DD/MM/YYYY (India locale)
 * @param {String} dateStr - Date string parseable by new Date()
 * @returns {String} - "DD/MM/YYYY" or "—" if invalid
 */
export const formatDateDMY = (dateStr) => {
  if (!dateStr) return "—";
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return "—";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getFullYear()}`;
};
