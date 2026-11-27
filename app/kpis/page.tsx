import { AppSidebar } from "@/components/app-sidebar"
import { SiteHeader } from "@/components/site-header"
import {
    SidebarInset,
    SidebarProvider,
} from "@/components/ui/sidebar"
import {Kpis} from "@/components/kpis/kpis";
import { Suspense } from "react";

export const metadata = {
    title: 'KPIs',
    description: 'KPIs',
}

export default function Page() {
    return (
        <SidebarProvider>
            <AppSidebar/>
            <SidebarInset>
                <SiteHeader />
                <Suspense fallback={<div className="p-5 text-sm text-muted-foreground">Loading KPIs...</div>}>
                    <Kpis/>
                </Suspense>
            </SidebarInset>
        </SidebarProvider>
    )
}
