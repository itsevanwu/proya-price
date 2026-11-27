import { Dashboard } from "@/components/dashboard";
import { dashboardTabs } from "@/lib/navigation";

export default async function Home({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const { tab } = await searchParams;
  const initialTab = dashboardTabs.find(({ id }) => id === tab)?.id ?? "fit";
  return <Dashboard key={initialTab} initialTab={initialTab} />;
}
