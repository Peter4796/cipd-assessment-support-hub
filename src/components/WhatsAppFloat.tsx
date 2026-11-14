"use client";

import { usePathname } from "next/navigation";
import { site, whatsappLink } from "@/lib/site";
import { Icon } from "@/components/Icon";
import { trackEvent } from "@/lib/analytics";
import { derivePageType } from "@/lib/leads/context";

/** Floating WhatsApp button — persistent conversion prompt on every page. */
export function WhatsAppFloat() {
  const pathname = usePathname();
  // P1.5: the prefilled message names the page the visitor is reading, so a
  // WhatsApp-first enquiry attributes itself in the conversation (the channel
  // the lead system cannot see). Path only, never query strings.
  // C6: a light qualification template so conversations start with unit and
  // stage instead of discovery questions (the first client's chat spent its
  // opening on exactly these). Unit prefilled when derivable from the path.
  const unitFromPath = pathname.match(/^\/cipd-units\/([357][a-z]{2}\d{2})/)?.[1]?.toUpperCase();
  const message = [
    "Hi, I'd like help with my CIPD assessment.",
    "",
    `Unit: ${unitFromPath ?? ""}`,
    "Stage: draft ready / just starting",
    "",
    `Page I'm reading: ${site.url}${pathname}`,
  ].join("\n");

  return (
    <a
      href={whatsappLink(message)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Chat with us on WhatsApp"
      onClick={() =>
        trackEvent("whatsapp_clicked", {
          location: "float",
          source_page_type: derivePageType(pathname),
          source_route: pathname,
        })
      }
      className="group fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full bg-[#25D366] px-4 py-3.5 text-white shadow-card-hover transition-transform hover:scale-105"
    >
      <Icon name="whatsapp" className="h-6 w-6" />
      <span className="hidden text-sm font-semibold sm:inline">Chat with us</span>
    </a>
  );
}
