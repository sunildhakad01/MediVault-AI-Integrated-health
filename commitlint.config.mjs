export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // Bodies carry finding references and wrapped prose; long lines are fine there.
    'body-max-line-length': [0],
    'footer-max-line-length': [0],
  },
};
