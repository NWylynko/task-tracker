"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import {
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";

type Props = {
  href: string;
  icon?: ReactNode;
  children: ReactNode;
  badge?: ReactNode;
  match?: "exact" | "prefix";
};

function NavLinkView({
  href,
  icon,
  children,
  badge,
  active,
}: Props & { active: boolean }) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active}>
        <Link
          href={href}
          onClick={() => {
            setOpenMobile(false);
          }}
        >
          {icon}
          <span className="truncate">{children}</span>
        </Link>
      </SidebarMenuButton>
      {badge !== undefined && badge !== null ? (
        <SidebarMenuBadge>{badge}</SidebarMenuBadge>
      ) : null}
    </SidebarMenuItem>
  );
}

function ActiveNavLink(props: Props) {
  const pathname = usePathname();
  const active =
    props.match === "prefix"
      ? pathname.startsWith(props.href)
      : pathname === props.href;
  return <NavLinkView {...props} active={active} />;
}

/**
 * A sidebar link that highlights the current page. The pathname is only known
 * at request time on dynamic routes, so the highlight streams in behind Suspense.
 */
export function NavLink(props: Props) {
  return (
    <Suspense fallback={<NavLinkView {...props} active={false} />}>
      <ActiveNavLink {...props} />
    </Suspense>
  );
}
