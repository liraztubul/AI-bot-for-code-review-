/** An error shown on the page (used instead of the browser's alert window). Renders nothing without a message. */
export default function ErrorMessage({ message, className = '' }) {
  if (!message) return null;
  return (
    <p role="alert" className={`p-3 rounded-md border border-red-500/40 bg-red-500/10 text-sm text-red-400 break-words ${className}`}>{message}</p>
  );
}
