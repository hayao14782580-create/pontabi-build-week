/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./app/**/*.{js,jsx,ts,tsx}', './src/**/*.{js,jsx,ts,tsx}'],
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: {
        // Warm travel tone for the Japan launch.
        base: '#F4EFE7',
        ink: '#2A211B',
        subtle: '#9A8E82',
        primary: {
          DEFAULT: '#BC4F38',
          dark: '#A23E2C',
        },
        mapBlue: '#2E6BFF',
        coral: '#BC4F38',
        success: '#23C16B',
        warn: '#FFA53C',
        card: '#FAF6F0',
        hairline: '#E7DECF',
      },
      borderRadius: {
        xl2: '20px',
        xl3: '28px',
      },
      fontFamily: {
        sans: ['System'],
      },
    },
  },
  plugins: [],
};
