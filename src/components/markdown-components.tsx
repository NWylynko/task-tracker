import type { Components } from "react-markdown";

/** Element overrides shared by rendered markdown and the editor preview. */
export const markdownComponents: Components = {
  a: ({ node: _node, href, children, ...props }) => {
    const external = typeof href === "string" && /^https?:\/\//.test(href);
    return (
      <a
        {...props}
        href={href}
        {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})}
      >
        {children}
      </a>
    );
  },
  // Attachments (marked by remarkAttachments): images open full size in a
  // new tab; videos play inline. Other images render as before.
  img: ({ node: _node, src, alt, ...props }) => {
    const { "data-attachment": kind, ...rest } = props as typeof props & {
      "data-attachment"?: string;
    };
    if (typeof src !== "string" || (kind !== "image" && kind !== "video")) {
      // eslint-disable-next-line @next/next/no-img-element
      return <img {...rest} src={src} alt={alt ?? ""} />;
    }
    const label = alt?.trim() || "Attachment";
    if (kind === "video") {
      return (
        <video
          src={src}
          controls
          preload="metadata"
          playsInline
          aria-label={label}
          className="my-2 block max-h-[32rem] w-full max-w-full rounded-md border bg-black"
          data-testid="attachment-video"
        >
          <a href={src}>{label}</a>
        </video>
      );
    }
    return (
      <a
        href={src}
        target="_blank"
        rel="noopener"
        className="inline-block max-w-full"
        data-testid="attachment-image"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={label}
          loading="lazy"
          decoding="async"
          className="my-2 max-h-[32rem] max-w-full rounded-md border"
        />
      </a>
    );
  },
  // GFM task lists render read-only checkboxes; give them a name for screen
  // readers (the state is announced from `checked`).
  input: ({ node: _node, type, ...props }) =>
    type === "checkbox" ? (
      <input {...props} type="checkbox" disabled aria-label="Task" />
    ) : (
      <input {...props} type={type} />
    ),
};
