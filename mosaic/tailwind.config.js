/** @type {import('tailwindcss').Config} */
export default {
  content: ["./src/**/*.{html,jsx,tsx,vue,js,ts}"],
  theme: {
    extend: {
      spacing: {
        '28': '28px', // Define a custom margin-top value
      },
      // Kitchen screen: read from two metres, touched with wet or gloved hands.
      fontSize: {
        'kds-small': ['20px', '28px'],
        'kds-note': ['24px', '28px'],
        'kds-dish': ['26px', '32px'],
        'kds-title': ['32px', '38px'],
        'kds-empty': ['40px', '46px'],
      },
      minHeight: { touch: '72px' },
      minWidth: { touch: '72px' },
    },
  },
  plugins: [],
}
