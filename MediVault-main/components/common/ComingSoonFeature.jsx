/**
 * Visible-but-disabled placeholder for features shipping in a later phase.
 * Spec: IoT integrations are COMING SOON — no live backend, clean extension point.
 */
export default function ComingSoonFeature({ icon = "🔌", title, description, buttonLabel }) {
  return (
    <div className="max-w-2xl mx-auto px-4 py-12 text-center">
      <div className="text-6xl mb-4">{icon}</div>
      <div className="inline-block px-3 py-1 mb-3 text-xs font-semibold tracking-wide uppercase bg-amber-100 text-amber-700 rounded-full">
        Coming soon
      </div>
      <h1 className="text-2xl font-bold text-gray-900 mb-2">{title}</h1>
      <p className="text-gray-500 mb-8">{description}</p>
      <button
        disabled
        title="Coming soon"
        className="px-6 py-3 bg-gray-200 text-gray-400 rounded-xl font-medium cursor-not-allowed"
      >
        {buttonLabel} — Coming soon
      </button>
    </div>
  );
}
