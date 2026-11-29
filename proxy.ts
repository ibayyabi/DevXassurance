import { NextResponse, type NextRequest } from "next/server";

// Same value as src/lib/auth/session.ts SESSION_COOKIE_NAME. Duplicated here
// because proxy.ts runs in the edge runtime, where the session module's pg
// dependency cannot be imported.
const SESSION_COOKIE_NAME = "xass_session";

export async function proxy(request: NextRequest) {
  // Cheap edge-side gate: /app requires the presence of the opaque session
  // cookie. Full session validation (and redirect on expiry) happens
  // server-side in requireUser() via src/lib/auth/session.ts.
  const hasSessionCookie = Boolean(request.cookies.get(SESSION_COOKIE_NAME)?.value);
  if (request.nextUrl.pathname.startsWith("/app") && !hasSessionCookie) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - images - .svg, .png, .jpg, .jpeg, .gif, .webp
     * Feel free to modify this pattern to include more paths.
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
