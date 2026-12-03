import { type INestApplication, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryService, MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';
import { apiPrefix } from '@unicore/shared';
import { isPublicKey } from '../src/common/public.decorator.js';

export interface AppRoute {
  /** `GET`, `POST`… */
  method: string;
  /** With the prefix and the route parameters filled in: `/v1/activities/<uuid>/room`. */
  path: string;
  /** Marked `@Public()` on the handler or its controller, read the way AuthGuard reads it. */
  isPublic: boolean;
}

/** What a route parameter such as `:id` becomes: a valid UUID that names nothing. */
export const routeParamValue = '00000000-0000-4000-8000-000000000000';

/** `@Controller()` and `@Get()` take a path or a list of paths, or none. */
type PathMetadata = string | string[] | undefined;

const asArray = (value: PathMetadata): string[] =>
  value === undefined ? [''] : Array.isArray(value) ? value : [value];

function joinPath(...parts: string[]) {
  const path = parts
    .flatMap((part) => part.split('/'))
    .filter(Boolean)
    .map((segment) => (segment.startsWith(':') ? routeParamValue : segment))
    .join('/');
  return `/${path}`;
}

/**
 * Every route of the app, taken from the controllers' metadata rather than listed by hand:
 * a route added later is covered without touching the tests that use this.
 */
export function listRoutes(app: INestApplication): AppRoute[] {
  const discovery = new DiscoveryService(app.get(ModulesContainer));
  const scanner = new MetadataScanner();
  const reflector = app.get(Reflector);
  const routes: AppRoute[] = [];

  for (const wrapper of discovery.getControllers()) {
    const controller = wrapper.metatype;
    const instance = wrapper.instance as Record<string, unknown> | undefined;
    if (!controller || !instance) continue;
    const controllerPaths = asArray(Reflect.getMetadata(PATH_METADATA, controller) as PathMetadata);

    for (const name of scanner.getAllMethodNames(Object.getPrototypeOf(instance) as object)) {
      const handler = instance[name] as (...args: unknown[]) => unknown;
      const handlerPath = Reflect.getMetadata(PATH_METADATA, handler) as PathMetadata;
      if (handlerPath === undefined) continue; // a helper method, not a route
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
      const isPublic =
        reflector.getAllAndOverride<boolean | undefined>(isPublicKey, [handler, controller]) ===
        true;
      for (const controllerPath of controllerPaths) {
        for (const path of asArray(handlerPath)) {
          routes.push({ method, path: joinPath(apiPrefix, controllerPath, path), isPublic });
        }
      }
    }
  }
  return routes;
}
