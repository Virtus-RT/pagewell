interface Props {
  onClick: () => void;
  disabled?: boolean;
}

export function GoogleButton({ onClick, disabled }: Props) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-11 items-center justify-center gap-2.5 rounded-full border border-line-strong bg-panel px-5 text-[15px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-surface-hover active:scale-[0.97] disabled:opacity-50"
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 18 18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M9 1.75 15 4.25v4.3c0 3.7-2.55 6.85-6 7.7-3.45-.85-6-4-6-7.7v-4.3l6-2.5Z" />
        <path d="m6.75 9.1 1.55 1.55 3.1-3.3" />
      </svg>
      Continue with SSO
    </button>
  );
}
