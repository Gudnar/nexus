import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from "@nestjs/common";
import { StoreAssetUpload, StoreCatalogQuery, StoreOrderInput, StorefrontSettings, WebOrderPatch, WebOrderStatus } from "@erp/contracts";
import { Ctx, Public, RequirePermission, type AppRequest } from "../common/decorators";
import { RequestContext } from "../common/request-context";
import { ZodPipe } from "../common/zod.pipe";
import { StorefrontService } from "./storefront.service";

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const slugOf = (s: string) => (SLUG.test(s) ? s : "-");
const uuid = new ParseUUIDPipe();

/** Tienda pública: sin sesión. Solo responde si la empresa activó su tienda. */
@Public()
@Controller("api/v1/public/store")
export class PublicStoreController {
  constructor(@Inject(StorefrontService) private readonly store: StorefrontService) {}

  @Get(":slug")
  info(@Param("slug") slug: string) { return this.store.info(slugOf(slug)); }

  @Get(":slug/products")
  products(@Param("slug") slug: string, @Query(new ZodPipe(StoreCatalogQuery)) q: StoreCatalogQuery) { return this.store.catalog(slugOf(slug), q); }

  @Post(":slug/orders") @HttpCode(201)
  order(@Param("slug") slug: string, @Body(new ZodPipe(StoreOrderInput)) b: StoreOrderInput, @Req() req: AppRequest) { return this.store.placeOrder(slugOf(slug), b, req.ip ?? null); }
}

/** Gestión de la tienda por el personal de la empresa. */
@Controller("api/v1/storefront")
export class StorefrontController {
  constructor(@Inject(StorefrontService) private readonly store: StorefrontService) {}

  @Get("settings") @RequirePermission("tenant.settings.read")
  settings(@Ctx() ctx: RequestContext) { return this.store.getSettings(ctx); }
  @Put("settings") @RequirePermission("tenant.settings.update")
  setSettings(@Ctx() ctx: RequestContext, @Body(new ZodPipe(StorefrontSettings)) b: StorefrontSettings) { return this.store.setSettings(ctx, b); }

  @Post("assets") @HttpCode(200) @RequirePermission("tenant.settings.update")
  asset(@Ctx() ctx: RequestContext, @Body(new ZodPipe(StoreAssetUpload)) b: StoreAssetUpload) { return this.store.uploadAsset(ctx, b); }

  @Get("orders") @RequirePermission("sales.read")
  orders(@Ctx() ctx: RequestContext, @Query("status", new ZodPipe(WebOrderStatus.optional())) status?: WebOrderStatus) { return this.store.listOrders(ctx, status); }
  @Patch("orders/:id") @RequirePermission("sales.create")
  patch(@Ctx() ctx: RequestContext, @Param("id", uuid) id: string, @Body(new ZodPipe(WebOrderPatch)) b: WebOrderPatch) { return this.store.setStatus(ctx, id, b.status); }
  @Post("orders/:id/sale") @HttpCode(200) @RequirePermission("sales.create")
  toSale(@Ctx() ctx: RequestContext, @Param("id", uuid) id: string) { return this.store.toSale(ctx, id); }
}
