# nestjs-reject-html

Rejects HTML in the requests of a NestJS application unless a route accepts it. It is a second layer against stored and reflected XSS, for when a front end puts text on a page without escaping it.

```ts
@Module({ imports: [RejectHtmlModule] })
export class AppModule {}
```

```
POST /comments  {"user":{"bio":"<img src=x onerror=alert(1)>"}}

400  {"message":"HTML is not allowed in body.user.bio","error":"Bad Request","statusCode":400}
```

## Install

Not on npm yet, the first release is coming soon.

It needs NestJS 11 or 12 and Node.js 20.19+ or 22.12+, and has no dependencies of its own. Import `RejectHtmlModule` once, in the root module.

## Accept HTML

```ts
@AcceptHtml('content', 'blocks.*.html') // only in these fields of the body
@Post('articles')
create(@Body() article: CreateArticleDto) {}

@AcceptHtml({ query: ['q'] }) // fields of the query or the route params
@Get('search')
search(@Query('q') q: string) {}

@AcceptHtml() // anywhere in the request, here for every route of the controller
@Controller('cms')
export class CmsController {}
```

- `*` stands for any key or array index. Accepting a field also accepts everything below it.
- A decorator on a route replaces the one on its controller.
- Accepted HTML is passed on as it is. Clean it before you store or show it, for example with [sanitize-html](https://www.npmjs.com/package/sanitize-html) or [DOMPurify](https://www.npmjs.com/package/dompurify).

## What is checked

| | |
|---|---|
| HTTP | body (JSON, form, text), query and route params, on Express and Fastify |
| Uploads | the text fields read by Nest's `FileInterceptor` and the other upload interceptors, and by `@fastify/multipart` with `attachFieldsToBody` |
| GraphQL | the arguments of queries, mutations and subscriptions. Name them from the argument on: `@AcceptHtml('input.content')` |
| WebSockets and microservices | the message data. The guard throws a `WsException` or an `RpcException` |

A string is rejected if it contains `<` followed by a letter, `/`, `!` or `?`. That is where a browser starts to read HTML, even if the tag is never closed. `I <3 you` and `1 < 2` are fine, but `a<b`, `List<String>` and `Jo <jo@example.com>` are not. Object keys are checked as well.

Requests are rejected and not cleaned, because removing parts of a text silently damages passwords, code and ordinary writing. If a password may contain `<`, accept that field: `@AcceptHtml('password')`. Webhooks from other services often need `@AcceptHtml()` too.

## What is not checked

This does not replace escaping in the front end, which is [the actual fix for XSS](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html). It does not cover:

- data that is already in your database, or that comes from somewhere else
- headers, cookies, and the names and content of uploaded files (Fastify's `attachFieldsToBody: true` puts the names in the body, so there they are checked)
- the fields of an upload if the handler has no parameter other than `@Req()` or `@Res()`, or reads them itself with `req.parts()`
- raw bodies (`Buffer`), and text that only becomes HTML later: JSON inside a string, base64, or two fields joined together
- arguments of GraphQL field resolvers, unless `fieldResolverEnhancers` contains `'guards'`
- handlers of other libraries, such as RabbitMQ consumers or bots
- text that ends up inside an attribute, a script or a link, such as `" onfocus="…` or `javascript:…`. Validate links as links, for example with `@IsUrl()`
- middleware, which runs before the check
- WebSocket gateways on NestJS 11, which does not run global guards for them. Add `@UseGuards(RejectHtmlGuard)` to the gateway
- microservices connected with `app.connectMicroservice()`, unless you pass `{ inheritAppConfig: true }`

## License

MIT
