import { useEffect, useRef, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import "./LoveEasterEgg.css";

const SHOW_LOVE_EASTER_EGG = false;

export function LoveEasterEgg() {
  const { user, loading } = useAuth();

  // Use only the authenticated account, never a profile field or a URL parameter.
  if (!SHOW_LOVE_EASTER_EGG || loading || user?.email.trim().toLowerCase() !== "led@epeac.com.br") return null;

  return <LoveSurprise key={user.id} />;
}

function LoveSurprise() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    dialog.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        className="love-easter-egg-peek"
        aria-label="Abrir uma surpresa"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <img
          src="/images/love-surprise/peeking.png"
          alt=""
          width="1024"
          height="1536"
          draggable={false}
        />
      </button>

      <dialog
        ref={dialogRef}
        className="love-easter-egg-dialog"
        aria-labelledby="love-easter-egg-message"
        onClose={() => setOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            const bounds = event.currentTarget.getBoundingClientRect();
            if (
              event.clientX < bounds.left || event.clientX > bounds.right ||
              event.clientY < bounds.top || event.clientY > bounds.bottom
            ) dialogRef.current?.close();
          }
        }}
      >
        <div className="love-easter-egg-content">
          <form method="dialog" className="love-easter-egg-close-form">
            <button type="submit" className="love-easter-egg-close" aria-label="Fechar surpresa" autoFocus>
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d="m6 6 12 12M6 18 18 6" />
              </svg>
            </button>
          </form>
          {open && (
            <img
              className="love-easter-egg-hug"
              src="/images/love-surprise/hug.png"
              alt="Personagem sorrindo de braços abertos, cercado de corações"
              width="1536"
              height="1024"
              draggable={false}
            />
          )}
          <h2 id="love-easter-egg-message">eu te amo um tanto assim!</h2>
          <span className="love-easter-egg-heart" aria-hidden="true">♥</span>
        </div>
      </dialog>
    </>
  );
}
