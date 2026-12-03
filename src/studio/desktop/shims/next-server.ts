// The web's API route files import NextRequest and NextResponse. On the desktop they are called with a plain Request
// by src/studio/desktop/api/, so these are the two classes with the little the routes use.
export class NextRequest extends Request {
    get nextUrl(): URL {
        return new URL(this.url);
    }
}

export class NextResponse extends Response {
    static json(body: unknown, init?: ResponseInit): NextResponse {
        return Response.json(body, init) as NextResponse;
    }
}

/** A Request in the shape the route files expect. */
export const asNextRequest = (request: Request): NextRequest => new NextRequest(request);
