import plugin from 'tailwindcss/plugin';

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: {
          // Themes from Settings swap these variables (index.css).
          bg: 'rgb(var(--canvas-bg) / <alpha-value>)',
          surface: 'rgb(var(--canvas-surface) / <alpha-value>)',
          border: 'rgb(var(--canvas-border) / <alpha-value>)',
          text: 'rgb(var(--canvas-text) / <alpha-value>)',
          muted: 'rgb(var(--canvas-muted) / <alpha-value>)',
          accent: 'rgb(var(--canvas-accent) / <alpha-value>)',
        },
      },
    },
  },
  plugins: [
    // `touch:` styles apply on screens without a mouse (phones, tablets), where hover never happens.
    plugin(({ addVariant, addUtilities }) => {
      addVariant('touch', '@media (hover: none) and (pointer: coarse)');
      addUtilities({
        '.no-scrollbar': { 'scrollbar-width': 'none' },
        '.no-scrollbar::-webkit-scrollbar': { display: 'none' },
      });
    }),
  ],
};
