// tailwind.config.js
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./lib/**/*.{js,ts,jsx,tsx}",
    "./context/**/*.{js,ts,jsx,tsx}",
    "./ai_vaidya/ui/**/*.{js,ts,jsx,tsx}",
  ],
  // darkMode: "class", // Enable dark mode with class strategy
  theme: {
    extend: {
      colors: {
        // WCAG AA (brief §6 Phase 8.1–8.2): shades the app uses for text are darkened so text
        // reaches ≥ 4.5:1 on every background it appears on (white, gray-50/100, the 50-tints),
        // fixing every screen at once (axe crawl, Gate 8; ratios in the phase 8 gate report).
        gray: { 400: "#5b6472", 500: "#5b6472" },
        red: { 400: "#b91c1c", 500: "#b91c1c", 600: "#b91c1c" },
        amber: { 500: "#b45309", 600: "#b45309" },
        cyan: { 600: "#0e7490" },
        emerald: { 600: "#047857" },
        teal: { 500: "#0f766e", 600: "#0f766e" },
        indigo: { 500: "#4f46e5" },
        // MediVault brand palette — emerald/teal primary
        brand: {
          50:  "#ecfdf5",
          100: "#d1fae5",
          200: "#a7f3d0",
          300: "#6ee7b7",
          400: "#34d399",
          500: "#10b981",
          600: "#059669",
          700: "#047857",
          800: "#065f46",
          900: "#064e3b",
        },
        purple: {
          50: "#f5f3ff",
          100: "#ede9fe",
          200: "#ddd6fe",
          300: "#c4b5fd",
          400: "#a78bfa",
          500: "#8b5cf6",
          600: "#7c3aed",
          700: "#6d28d9",
          800: "#5b21b6",
          900: "#4c1d95",
        },
        fuchsia: {
          50: "#fdf4ff",
          100: "#fae8ff",
          200: "#f5d0fe",
          300: "#f0abfc",
          400: "#e879f9",
          500: "#d946ef",
          600: "#c026d3",
          700: "#a21caf",
          800: "#86198f",
          900: "#701a75",
        },
      },
      animation: {
        marquee: "marquee 25s linear infinite",
        progressAnimation: "progressAnimation 2s ease-out forwards",
        slowSlideDown: "slowSlideDown 1.2s ease-out",
        float: "float 6s ease-in-out infinite",
      },
      keyframes: {
        marquee: {
          "0%": { transform: "translateX(100%)" },
          "100%": { transform: "translateX(-100%)" },
        },
        float: {
          "0%, 100%": { transform: "translateY(0px)" },
          "50%": { transform: "translateY(-20px)" },
        },
        progressAnimation: {
          "0%": { width: "0%" },
          "100%": { width: "75%" },
        },
        slowSlideDown: {
          "0%": { transform: "translateY(-100%)" },
          "15%": { transform: "translateY(-90%)" },
          "30%": { transform: "translateY(-75%)" },
          "50%": { transform: "translateY(-50%)" },
          "70%": { transform: "translateY(-25%)" },
          "85%": { transform: "translateY(-10%)" },
          "100%": { transform: "translateY(0)" },
        },
        spin: {
          "0%": { transform: "rotate(0deg)" },
          "100%": { transform: "rotate(360deg)" },
        },
        "spin-reverse": {
          "0%": { transform: "rotate(0deg)" },
          "100%": { transform: "rotate(-360deg)" },
        },
        pulse: {
          "0%, 100%": {
            transform: "scale(1)",
            opacity: 0.4,
          },
          "50%": {
            transform: "scale(1.1)",
            opacity: 0.7,
          },
        },
      },
      backgroundImage: {
        "gradient-radial": "radial-gradient(var(--tw-gradient-stops))",
        "gradient-conic":
          "conic-gradient(from 180deg at 50% 50%, var(--tw-gradient-stops))",
      },
    },
  },
  plugins: [],
};
