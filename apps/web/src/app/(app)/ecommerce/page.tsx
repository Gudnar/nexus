import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { getMe, getPriceLists, getStorefrontOrders, getStorefrontSettings, getWarehouses } from "@/lib/api";
import { EcommerceManager } from "./ecommerce-manager";

export const metadata: Metadata = { title: "Tienda online" };

export default async function EcommercePage() {
  const me = await getMe();
  const perms = new Set(me.permissions);
  if (!perms.has("tenant.settings.read")) redirect("/dashboard");
  const [settings, orders, lists, warehouses] = await Promise.all([
    getStorefrontSettings(),
    perms.has("sales.read") ? getStorefrontOrders().catch(() => []) : Promise.resolve([]),
    getPriceLists().catch(() => []),
    getWarehouses().catch(() => []),
  ]);
  return (
    <>
      <PageHeader title="Tienda online" description="Tu catálogo público: los clientes ven productos, precios y disponibilidad, arman su carrito y envían el pedido por WhatsApp. Aquí atiendes esos pedidos y configuras la tienda." />
      <EcommerceManager
        slug={me.tenant.slug} initial={settings} orders={orders}
        lists={lists.filter((l) => l.status === "ACTIVE").map((l) => ({ id: l.id, name: l.name, currency: l.currency }))}
        warehouses={warehouses.filter((w) => w.status === "ACTIVE").map((w) => ({ id: w.id, name: w.name }))}
        can={{ edit: perms.has("tenant.settings.update"), attend: perms.has("sales.create") }}
      />
    </>
  );
}
