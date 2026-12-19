"use client";

// Draws lib/askDialogs.ts's questions in the Studio's own style. Mounted once, next to the toasts (app/providers.tsx; the desktop
// frame's StudioApp.tsx).
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { buttonVariants } from "@/components/ui/button";
import { currentAsk, registerAskHost, settleAsk, subscribeAsk, type AskRequest } from "@/lib/askDialogs";
import { cn } from "@/lib/utils";

export function AppDialogHost() {
  const request = useSyncExternalStore(subscribeAsk, currentAsk, () => null);
  useEffect(() => registerAskHost(), []);
  if (!request) return null;
  return <AskDialog key={request.id} request={request} />;
}

function AskDialog({ request }: { request: AskRequest }) {
  const [text, setText] = useState(request.type === "text" ? request.defaultValue : "");
  const cancel = () => settleAsk(request.id, request.type === "confirm" ? false : null);
  const ok = () => settleAsk(request.id, request.type === "text" ? text : true);
  const danger = request.type !== "text" && request.kind === "danger";
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) cancel(); }}>
      <AlertDialogContent
        onKeyDown={(event) => {
          if (event.key === "Enter" && request.type === "text") {
            event.preventDefault();
            ok();
          }
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{request.title}</AlertDialogTitle>
          {request.message && <AlertDialogDescription className="whitespace-pre-wrap">{request.message}</AlertDialogDescription>}
        </AlertDialogHeader>
        {request.type === "text" && (
          <Input autoFocus value={text} placeholder={request.placeholder} onChange={(event) => setText(event.target.value)} aria-label={request.title} />
        )}
        <AlertDialogFooter>
          {request.type !== "message" && <AlertDialogCancel onClick={cancel}>{request.type === "confirm" ? request.cancelLabel : "Cancel"}</AlertDialogCancel>}
          <AlertDialogAction autoFocus={request.type !== "text"} onClick={ok} className={cn(danger && buttonVariants({ variant: "destructive" }))}>
            {request.okLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
