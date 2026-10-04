// Variables set empty (= unset) for every test run. Prisma Client loads backend/.env
// for any variable that is missing, so deleting them is not enough: a developer's
// .env would point tests at their Valkey, mail server, SMS gateway or payment keys.
// Suites that need one of these start their own service and set it explicitly.
export const ISOLATED_ENV = Object.fromEntries(
  [
    'REDIS_URL',
    'EMAIL_HOST',
    'EMAIL_USER',
    'EMAIL_PASSWORD',
    'TWILIO_ACCOUNT_SID',
    'TWILIO_AUTH_TOKEN',
    'TWILIO_FROM_NUMBER',
    'MSG91_API_KEY',
    'MSG91_TEMPLATE_ID',
    'RAZORPAY_KEY_ID',
    'RAZORPAY_KEY_SECRET',
    'RAZORPAY_WEBHOOK_SECRET',
    'ABDM_CLIENT_ID',
    'ABDM_CLIENT_SECRET',
    'RATE_LIMIT_LOGIN_ATTEMPTS',
    'AUTH_OTP_MAX_PER_HOUR',
  ].map((k) => [k, '']),
);
