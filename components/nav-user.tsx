"use client"

import {
  BadgeCheck,
  Bell,
  ChevronsUpDown,
  CreditCard,
  LifeBuoy,
  LogOut,
  Sparkles,
  Users,
} from "lucide-react"
import Link from "next/link"
import { useProfile } from "@/hooks/use-profile"
import { getSubscriptionAccessState } from "@/lib/subscription-state"
import { submitLogout } from "@/components/logout/logout-button"

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"

export function NavUser({
  user,
}: {
  user?: {
    name: string
    email: string
    avatar: string
  }
}) {
  const { isMobile } = useSidebar()
  const { profile } = useProfile()
  const givenName = typeof profile?.given_name === "string" ? profile.given_name : ""
  const familyName = typeof profile?.family_name === "string" ? profile.family_name : ""
  const displayName = [givenName, familyName].filter(Boolean).join(" ") || "--"
  const email =
    user?.email || (typeof profile?.email === "string" ? profile.email : "--")
  const avatar =
    user?.avatar || (typeof profile?.picture === "string" ? profile.picture : "")
  const planRaw =
    (typeof profile?.tenant_plan === "string" && profile.tenant_plan) ||
    (typeof profile?.["custom:plan"] === "string" && profile["custom:plan"]) || ""
  const accessState = getSubscriptionAccessState({
    plan: planRaw || profile?.tenant_plan,
    tenantStatus: profile?.effective_tenant_status ?? profile?.tenant_status,
    subscriptionStatus: profile?.["custom:sub_status"],
  })
  const appRole = typeof profile?.app_role === "string" ? profile.app_role : "admin"
  const showUpgrade = appRole !== "manager" && (accessState.plan === "free" || accessState.plan === "launch")

  const initials = (displayName === "--" ? "" : displayName)
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("") || "U"

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <Avatar className="h-8 w-8 rounded-lg">
                <AvatarImage src={avatar} alt={displayName} />
                <AvatarFallback className="rounded-lg">{initials}</AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{displayName}</span>
                <span className="truncate text-xs">{email}</span>
              </div>
              <ChevronsUpDown className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                <Avatar className="h-8 w-8 rounded-lg">
                  <AvatarImage src={avatar} alt={displayName} />
                  <AvatarFallback className="rounded-lg">{initials}</AvatarFallback>
                </Avatar>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">{displayName}</span>
                  <span className="truncate text-xs">{email}</span>
                </div>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {showUpgrade && (
              <>
                <DropdownMenuGroup>
                  <DropdownMenuItem asChild>
                    <Link href="/account-and-subscription?upgrade=professional&step=payment">
                      <Sparkles />
                      Upgrade to Professional
                    </Link>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuGroup>
              <DropdownMenuItem asChild>
                <Link href="/account-and-subscription">
                  <BadgeCheck />
                  Account and Subscription
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/billing">
                  <CreditCard />
                  Billing
                </Link>
              </DropdownMenuItem>
              {!accessState.accessRestricted && (
                <>
                  <DropdownMenuItem asChild>
                    <Link href="/help-center">
                      <LifeBuoy />
                      Help Center
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/users">
                      <Users />
                      Manage Users
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/notifications">
                      <Bell />
                      Notifications
                    </Link>
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault()
                submitLogout()
              }}
            >
              <LogOut />
              Log out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
