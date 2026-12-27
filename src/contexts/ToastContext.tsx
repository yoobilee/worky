"use client";

import { createContext, useContext, useState, useCallback, useRef } from "react";
import Toast from "@/components/Toast";

export type ToastType = "success" | "error" | "info";

export interface ToastItem {
  id: string;
  type: ToastType;
  message: string;
  scope?: string;
}

interface ToastContextValue {
  success: (msg: string) => void;
  error:   (msg: string, scope?: string) => void;
  info:    (msg: string) => void;
  dismissScope: (scope: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const counterRef = useRef(0);

  const add = useCallback((type: ToastType, message: string, scope?: string) => {
    const id = `toast-${++counterRef.current}`;
    setToasts((prev) => {
      const remaining = scope === undefined ? prev : prev.filter(toast => toast.scope !== scope);
      const next = [...remaining, { id, type, message, scope }];
      return next.length > 3 ? next.slice(next.length - 3) : next;
    });
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3000);
  }, []);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const dismissScope = useCallback((scope: string) => {
    setToasts(prev => prev.some(toast => toast.scope === scope) ? prev.filter(toast => toast.scope !== scope) : prev);
  }, []);

  const value: ToastContextValue = {
    success: (msg) => add("success", msg),
    error:   (msg, scope) => add("error", msg, scope),
    info:    (msg) => add("info",    msg),
    dismissScope,
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <Toast toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
