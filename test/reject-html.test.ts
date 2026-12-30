import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Body, Controller, createParamDecorator, Get, Module, Param, Post, Query, Req, UploadedFile, UseInterceptors, type INestApplication } from '@nestjs/common';
import { APP_PIPE, NestFactory } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import multipart from '@fastify/multipart';
import { AcceptHtml, RejectHtmlModule } from 'nestjs-reject-html';

@Controller()
class AppController {
  @Post('comments') comment(@Body() body: any) { return { body }; }
  @Post('ok') ok(@Body() _body: any) { return 'ok'; }
  @AcceptHtml('content') @Post('ok-content') okContent(@Body() _body: any) { return 'ok'; }
  @Post('raw') raw(@Req() req: any) { return { body: req.body }; }
  @Get('search') search(@Query('q') q: any) { return { q }; }
  @Get('users/:name') user(@Param('name') name: string) { return { name }; }
  @AcceptHtml() @Post('any') any(@Body() body: any) { return { body }; }
  @AcceptHtml('content', 'blocks.*.html') @Post('articles') article(@Body() body: any) { return { body }; }
  @AcceptHtml({ query: ['q'] }) @Get('html-search') htmlSearch(@Query() query: any) { return { query }; }
}
const Form = createParamDecorator((_, context) => context.switchToHttp().getRequest().body);
// Runs before the pipe of the package and hides the text in a Map.
const toMap = { transform: (value: any, { type }: any) => (type === 'body' && value?.map ? new Map([['a', value.title]]) : value) };

@Controller('uploads')
class UploadController {
  @Post() @UseInterceptors(FileInterceptor('file')) up(@Body() body: any, @UploadedFile() file: any) { return { body, size: file?.size }; }
  @Post('form') @UseInterceptors(FileInterceptor('file')) form(@Form() body: any) { return { body }; }
  @Post('req') @UseInterceptors(FileInterceptor('file')) req(@UploadedFile() _file: any, @Req() req: any) { return { body: req.body }; }
  @Post('one') @UseInterceptors(FileInterceptor('file')) one(@Body('title') title: any) { return { title }; }
  @AcceptHtml('title') @Post('html') @UseInterceptors(FileInterceptor('file')) html(@Body() body: any, @Body('title') title: any) { return { body, title }; }
}
@AcceptHtml() @Controller('cms')
class CmsController {
  @Post() save(@Body() body: any) { return { body }; }
  @AcceptHtml('content') @Post('strict') strict(@Body() body: any) { return { body }; }
}

@Module({ imports: [RejectHtmlModule], controllers: [AppController, CmsController] }) class CommonModule {}
@Module({ providers: [{ provide: APP_PIPE, useValue: toMap }] }) class MapModule {}
@Module({ imports: [MapModule, CommonModule], controllers: [UploadController] }) class ExpressModule {}

const XSS = '<img src=x onerror=alert(1)>';
let url: string;
const post = async (path: string, body: unknown, type = 'application/json') => {
  const res = await fetch(url + path, body instanceof FormData ? { method: 'POST', body }
    : { method: 'POST', headers: { 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: res.status, text: await res.text() };
};
const get = async (path: string) => { const res = await fetch(url + path); return { status: res.status, text: await res.text() }; };

for (const [name, create] of [
  ['express', () => NestFactory.create(ExpressModule, { logger: false })],
  ['fastify', async () => {
    const app = await NestFactory.create<NestFastifyApplication>(CommonModule, new FastifyAdapter(), { logger: false });
    await app.register(multipart as any, { attachFieldsToBody: true });
    return app;
  }],
] as [string, () => Promise<INestApplication>][]) {
  describe(name, () => {
    let app: INestApplication;
    before(async () => { app = await create(); await app.listen(0, '127.0.0.1'); url = (await app.getUrl()).replace('[::1]', '127.0.0.1'); });
    after(() => app.close());

    test('rejects HTML in the body and names the field', async () => {
      const res = await post('/comments', { user: { bio: [XSS] } });
      assert.equal(res.status, 400);
      assert.match(res.text, /body\.user\.bio\.0/);
      assert.doesNotMatch(res.text, /onerror/);
    });
    test('rejects HTML in a key without repeating it', async () => {
      const res = await post('/comments', { a: { [XSS]: 1 } });
      assert.equal(res.status, 400);
      assert.doesNotMatch(res.text, /onerror/);
    });
    test('covers urlencoded bodies, @Req(), query and params', async () => {
      assert.equal((await post('/comments', 'a=' + encodeURIComponent(XSS), 'application/x-www-form-urlencoded')).status, 400);
      assert.equal((await post('/raw', { a: XSS })).status, 400);
      assert.equal((await get('/search?q=' + encodeURIComponent(XSS))).status, 400);
      assert.equal((await get('/users/' + encodeURIComponent('<svg onload=alert(1)>'))).status, 400);
    });
    test('leaves ordinary text alone', async () => {
      for (const text of ['I <3 you', '1 < 2 && 3 > 2', 'Tom & "Jerry"', "O'Brien", 'javascript is nice', 'x <- y'])
        assert.equal((await post('/comments', { text })).text, JSON.stringify({ body: { text } }));
    });
    test('accepts HTML only where @AcceptHtml says so', async () => {
      assert.equal((await post('/any', { a: XSS })).status, 201);
      assert.equal((await post('/cms', { a: XSS })).status, 201);
      assert.equal((await post('/cms/strict', { a: XSS })).status, 400);
      assert.equal((await post('/articles', { content: XSS, blocks: [{ html: XSS }] })).status, 201);
      assert.equal((await post('/articles', { content: 'x', title: XSS })).status, 400);
      assert.equal((await post('/articles', { blocks: [{ title: XSS }] })).status, 400);
      assert.equal((await post('/articles', { 'blocks.0.html': XSS })).status, 400);
      assert.equal((await get('/html-search?q=' + encodeURIComponent(XSS))).status, 200);
      assert.equal((await get('/html-search?p=' + encodeURIComponent(XSS))).status, 400);
    });
    if (name === 'fastify') test('covers the text fields of uploads', async () => {
      const form = (title: string) => { const f = new FormData(); f.set('content', title); f.set('file', new Blob(['<p>file</p>']), 'a.html'); return f; };
      const res = await post('/ok', form(XSS));
      assert.equal(res.status, 400);
      assert.match(res.text, /body\.content/);
      assert.deepEqual(await post('/ok', form('fine')), { status: 201, text: 'ok' });
      assert.equal((await post('/ok-content', form(XSS))).status, 201);
    });
    if (name === 'express') test('covers the text fields of uploads', async () => {
      const form = (title: string, other = 'ok') => { const f = new FormData(); f.set('title', title); f.set('other', other); f.set('file', new Blob(['<p>file</p>']), 'a.html'); return f; };
      assert.equal((await post('/uploads', form('fine'))).status, 201);
      assert.equal((await post('/uploads', form(XSS))).status, 400);
      for (const path of ['one', 'form', 'req']) assert.equal((await post('/uploads/' + path, form(XSS))).status, 400, path);
      const mapped = form(XSS); mapped.set('map', '1');
      assert.equal((await post('/uploads', mapped)).status, 400);
      assert.equal((await post('/uploads/html', form(XSS))).status, 201);
      assert.equal((await post('/uploads/html', form('fine', XSS))).status, 400);
    });
  });
}

