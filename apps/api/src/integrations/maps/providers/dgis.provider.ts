/**
 * dgis (2GIS) MapProvider adapter: Catalog for search, Routing for distance.
 */
import type {
  AutocompleteSuggestion,
  Distance,
  Eta,
  GeocodeResult,
  LatLng,
  MapProvider,
  Route,
  RouteOptions,
} from '@bazar/maps';
import type { MapsConfig } from '../../../config/index.js';
import type { Logger } from '../../../infrastructure/logger/index.js';
import { providerErrors } from '../../../infrastructure/telemetry/metrics.js';
import { estimatedEta, fetchWithTimeout, haversineDistance } from '../map-provider.interface.js';
import { OsmMapProvider } from './osm.provider.js';

const CATALOG = 'https://catalog.api.2gis.com/3.0/items';
const FIELDS = 'items.point,items.adm_div,items.address,items.full_address_name';
const ROUTING = 'https://routing.api.2gis.com/routing/7.0.0/global';

interface DgisItem {
  id: string;
  type?: string;
  name: string;
  full_name?: string;
  full_address_name?: string;
  address_name?: string;
  point?: { lat: number; lon: number };
  adm_div?: { type: string; name: string }[];
}

interface DgisCatalogBody {
  meta?: { code?: number; error?: { message?: string } };
  result?: { items?: DgisItem[] };
}

/**
 * 2GIS knows Uzbek bazaars and business names better than the global
 * providers, which is exactly what a customer types when they mean a stall.
 */
export class DgisMapProvider implements MapProvider {
  readonly id = '2gis';
  /** Names the spots 2GIS draws but has no addresses for: Urgench is one whole such city. */
  private readonly osm: OsmMapProvider;

  constructor(
    private readonly config: MapsConfig,
    private readonly logger: Logger,
    private readonly apiKey: string,
  ) {
    this.osm = new OsmMapProvider(config, logger);
  }

  /**
   * The catalog answers HTTP 200 even to a wrong or expired key: the real status is `meta.code`.
   * 404 there means nothing was found; anything else is logged, or a dead key would look like
   * an address nobody has heard of.
   */
  private async catalog(
    path: '' | '/geocode',
    query: Record<string, string>,
    operation: 'geocode' | 'reverse_geocode',
  ): Promise<DgisItem[]> {
    const params = new URLSearchParams({
      ...query,
      key: this.apiKey,
      fields: FIELDS,
      locale: 'ru_UZ',
    });

    try {
      const response = await fetchWithTimeout(
        `${CATALOG}${path}?${params.toString()}`,
        this.config.timeoutMs,
      );
      const body = response.ok ? ((await response.json()) as DgisCatalogBody) : {};
      const code = body.meta?.code ?? response.status;
      if (code === 404) return [];
      if (code !== 200) {
        providerErrors.labels('2gis', operation).inc();
        this.logger.warn({ code, reason: body.meta?.error?.message }, '2gis catalog refused');
        return [];
      }
      return body.result?.items ?? [];
    } catch (error) {
      providerErrors.labels('2gis', operation).inc();
      this.logger.warn({ err: error }, '2gis catalog request failed');
      return [];
    }
  }

  private async search(query: string, near?: LatLng): Promise<DgisItem[]> {
    return this.catalog(
      '',
      {
        q: query,
        page_size: '10',
        ...(near !== undefined ? { location: `${near.lng},${near.lat}` } : {}),
      },
      'geocode',
    );
  }

  async geocode(query: string, near?: LatLng): Promise<GeocodeResult[]> {
    return (await this.search(query, near)).flatMap(toGeocodeResult);
  }

  /** Where a courier can go: a house, else its street. Never a district, a square or a «Pavilion». */
  async reverseGeocode(point: LatLng): Promise<GeocodeResult | null> {
    const items = await this.catalog(
      '/geocode',
      {
        lat: String(point.lat),
        lon: String(point.lng),
        radius: '200',
        type: 'building,street',
      },
      'reverse_geocode',
    );
    // Nearest first. A building without a street address of its own is «Object» or «Entrance».
    const best =
      items.find((item) => item.type === 'building' && item.address_name !== undefined) ??
      items.find((item) => item.type === 'street');
    const found = best === undefined ? undefined : toGeocodeResult(best)[0];
    if (found !== undefined) return found;

    const known = await this.osm.reverseGeocode(point);
    return known?.components.street === undefined ? null : known;
  }

  async autocomplete(query: string, near?: LatLng): Promise<AutocompleteSuggestion[]> {
    return (await this.search(query, near)).map((item) => ({
      id: item.id,
      title: item.name,
      ...(item.address_name !== undefined ? { subtitle: item.address_name } : {}),
      ...(item.point !== undefined ? { point: { lat: item.point.lat, lng: item.point.lon } } : {}),
    }));
  }

  async route(from: LatLng, to: LatLng, options?: RouteOptions): Promise<Route | null> {
    try {
      const response = await fetchWithTimeout(
        `${ROUTING}?key=${this.apiKey}`,
        this.config.timeoutMs,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            points: [
              { type: 'stop', lon: from.lng, lat: from.lat },
              { type: 'stop', lon: to.lng, lat: to.lat },
            ],
            transport: options?.mode === 'walking' ? 'walking' : 'driving',
            route_mode: 'fastest',
          }),
        },
      );

      if (!response.ok) {
        providerErrors.labels('2gis', 'route').inc();
        this.logger.warn({ status: response.status }, '2gis routing refused');
        return null;
      }

      const body = (await response.json()) as {
        result?: { total_distance: number; total_duration: number }[];
      };
      const result = body.result?.[0];
      if (result === undefined) return null;

      return {
        legs: [
          {
            from,
            to,
            distanceMeters: Math.round(result.total_distance),
            durationSeconds: Math.round(result.total_duration),
          },
        ],
        distanceMeters: Math.round(result.total_distance),
        durationSeconds: Math.round(result.total_duration),
      };
    } catch (error) {
      providerErrors.labels('2gis', 'route').inc();
      this.logger.warn({ err: error }, '2gis routing request failed');
      return null;
    }
  }

  async distance(from: LatLng, to: LatLng, options?: RouteOptions): Promise<Distance> {
    const route = await this.route(from, to, options);
    return route === null
      ? haversineDistance(from, to)
      : { meters: route.distanceMeters, source: 'route' };
  }

  async eta(from: LatLng, to: LatLng, options?: RouteOptions): Promise<Eta> {
    const route = await this.route(from, to, options);
    if (route === null) return estimatedEta(from, to);

    return {
      seconds: route.durationSeconds,
      arrivesAt: new Date(Date.now() + route.durationSeconds * 1000),
      source: 'route',
    };
  }
}

/** Items without coordinates cannot be delivered to, so they are dropped. */
function toGeocodeResult(item: DgisItem): GeocodeResult[] {
  if (item.point === undefined) return [];

  const division = (type: string): string | undefined =>
    item.adm_div?.find((entry) => entry.type === type)?.name;

  return [
    {
      point: { lat: item.point.lat, lng: item.point.lon },
      formattedAddress: item.full_address_name ?? item.full_name ?? item.address_name ?? item.name,
      components: {
        ...(division('country') !== undefined ? { country: division('country') } : {}),
        ...(division('region') !== undefined ? { region: division('region') } : {}),
        ...(division('city') !== undefined ? { city: division('city') } : {}),
        ...(division('district') !== undefined ? { district: division('district') } : {}),
      },
      confidence: 0.85,
    },
  ];
}
