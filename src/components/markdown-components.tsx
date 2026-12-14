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
  // GFM task lists render read-only checkboxes; give them a name for screen
  // readers (the state is announced from `checked`).
  input: ({ node: _node, type, ...props }) =>
    type === "checkbox" ? (
      <input {...props} type="checkbox" disabled aria-label="Task" />
    ) : (
      <input {...props} type={type} />
    ),
};
