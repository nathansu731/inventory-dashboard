import { AppSidebar } from "@/components/app-sidebar"
import { SiteHeader } from "@/components/site-header"
import {
    SidebarInset,
    SidebarProvider,
} from "@/components/ui/sidebar"
import {KpiNavigator} from "@/components/kpi-navigator/kpi-navigator";
import { Suspense } from "react";

export const metadata = {
    title: 'KPI Navigator',
    description: 'KPI Navigator',
}

export default function Page() {
    return (
        <SidebarProvider>
            <AppSidebar/>
            <SidebarInset>
                <SiteHeader />
                <Suspense fallback={<div className="p-5 text-sm text-muted-foreground">Loading KPI Explorer...</div>}>
                    <KpiNavigator/>
                </Suspense>
            </SidebarInset>
        </SidebarProvider>
    )
}
