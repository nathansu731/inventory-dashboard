"use client";

import { useEffect, useState } from "react";

export type UserProfile = Record<string, unknown> & {
    email?: string;
    name?: string;
    given_name?: string;
    family_name?: string;
    picture?: string;
    sub?: string;
    app_role?: "admin" | "manager";
    tenant_plan?: string | null;
    tenant_status?: string | null;
    effective_tenant_status?: string | null;
    is_on_free_plan?: boolean;
    access_restricted?: boolean;
    company_name?: string | null;
};

type UseProfileState = {
    profile: UserProfile | null;
    isLoading: boolean;
    error: string | null;
};

export const useProfile = (): UseProfileState => {
    const [profile, setProfile] = useState<UserProfile | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let activeRequest: AbortController | undefined;

        const loadProfile = async () => {
            activeRequest?.abort();
            const controller = new AbortController();
            activeRequest = controller;
            setIsLoading(true);
            setError(null);
            try {
                const response = await fetch("/api/auth/me", {
                    signal: controller.signal,
                });
                if (controller.signal.aborted) return;
                if (!response.ok) {
                    if (response.status === 401) {
                        setProfile(null);
                    } else {
                        setError(`profile_error_${response.status}`);
                    }
                    return;
                }
                const payload = (await response.json()) as { profile?: UserProfile };
                if (!controller.signal.aborted) {
                    setProfile(payload.profile ?? null);
                }
            } catch {
                if (!controller.signal.aborted) {
                    setError("profile_error");
                }
            } finally {
                if (!controller.signal.aborted) {
                    setIsLoading(false);
                }
            }
        };

        void loadProfile();
        const refreshProfile = () => {
            void loadProfile();
        };
        window.addEventListener("tenant-profile-updated", refreshProfile);

        return () => {
            activeRequest?.abort();
            window.removeEventListener("tenant-profile-updated", refreshProfile);
        };
    }, []);

    return { profile, isLoading, error };
};
