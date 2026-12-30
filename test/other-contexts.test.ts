import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer, type AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';
import { Controller, Module, UseGuards, type INestApplication } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { Args, Field, GraphQLModule, InputType, Mutation, Query, Resolver } from '@nestjs/graphql';
import { ClientProxyFactory, MessagePattern, Payload, Transport, type ClientProxy } from '@nestjs/microservices';
import { WsAdapter } from '@nestjs/platform-ws';
import { MessageBody, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { firstValueFrom } from 'rxjs';
import { WebSocket } from 'ws';
import { AcceptHtml, RejectHtmlGuard, RejectHtmlModule } from 'nestjs-reject-html';

const nestVersion = parseInt(require('@nestjs/core/package.json').version);
const freePort = () =>
  new Promise<number>(resolve => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

const XSS = '<img src=x onerror=alert(1)>';

@InputType()
class PostInput {
  @Field(() => String) title!: string;
  @Field(() => String) content!: string;
}

@Resolver()
class PostResolver {
  @Query(() => String) echo(@Args('text', { type: () => String }) text: string) { return text; }
  @AcceptHtml('input.content')
  @Mutation(() => String) save(@Args('input', { type: () => PostInput }) input: PostInput) { return input.content; }
}

// NestJS 11 does not run global guards for gateways.
@UseGuards(...(nestVersion < 12 ? [RejectHtmlGuard] : []))
@WebSocketGateway({ path: '/ws' })
class ChatGateway {
  @SubscribeMessage('say') say(@MessageBody() data: any) { return { event: 'said', data }; }
  @AcceptHtml('html') @SubscribeMessage('sayHtml') sayHtml(@MessageBody() data: any) { return { event: 'said', data }; }
}

@Controller()
class MathController {
  @MessagePattern('echo') echo(@Payload() data: any) { return data; }
  @AcceptHtml() @MessagePattern('echoHtml') echoHtml(@Payload() data: any) { return data; }
}

@Module({
  imports: [
    RejectHtmlModule,
    GraphQLModule.forRoot<ApolloDriverConfig>({ driver: ApolloDriver, autoSchemaFile: true, graphiql: false, playground: false } as ApolloDriverConfig),
  ],
  providers: [PostResolver, ChatGateway],
  controllers: [MathController],
})
class AppModule {}

describe('other contexts', () => {
  let app: INestApplication;
  let client: ClientProxy;
  let url: string;

  before(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    app.useWebSocketAdapter(new WsAdapter(app));
    const options = { host: '127.0.0.1', port: await freePort() };
    app.connectMicroservice({ transport: Transport.TCP, options }, { inheritAppConfig: true });
    await app.startAllMicroservices();
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    client = ClientProxyFactory.create({ transport: Transport.TCP, options });
  });
  after(async () => {
    client.close();
    await app.close();
  });

  const gql = async (query: string, variables: object) => {
    const res = await fetch(url + '/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    return res.text();
  };

  test('GraphQL arguments', async () => {
    const rejected = await gql('query($t: String!) { echo(text: $t) }', { t: XSS });
    assert.match(rejected, /HTML is not allowed in args\.text/);
    assert.match(await gql('query($t: String!) { echo(text: $t) }', { t: 'I <3 you' }), /"echo":"I <3 you"/);
    const save = 'mutation($i: PostInput!) { save(input: $i) }';
    assert.match(await gql(save, { i: { title: 'x', content: XSS } }), /"save":"<img/);
    assert.match(await gql(save, { i: { title: XSS, content: 'x' } }), /args\.input\.title/);
  });

  const say = (event: string, data: unknown) =>
    new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(url.replace('http', 'ws') + '/ws');
      socket.on('open', () => socket.send(JSON.stringify({ event, data })));
      socket.on('message', message => { socket.close(); resolve(String(message)); });
      socket.on('error', reject);
      // NestJS 11 does not send exceptions to clients of the ws adapter.
      if (nestVersion < 12) setTimeout(() => { socket.close(); resolve('(no reply)'); }, 500).unref();
    });

  test('WebSocket messages', async () => {
    const rejected = await say('say', { text: XSS });
    assert.match(rejected, nestVersion < 12 ? /^\(no reply\)$/ : /HTML is not allowed in message\.text/);
    assert.doesNotMatch(rejected, /onerror/);
    assert.match(await say('say', { text: 'hi' }), /"said"/);
    assert.match(await say('sayHtml', { html: XSS }), /"said"/);
    assert.doesNotMatch(await say('sayHtml', { text: XSS }), /said/);
  });

  test('microservice messages', async () => {
    await assert.rejects(firstValueFrom(client.send('echo', { text: XSS })), { message: 'HTML is not allowed in message.text' });
    assert.deepEqual(await firstValueFrom(client.send('echo', { text: 'hi' })), { text: 'hi' });
    assert.deepEqual(await firstValueFrom(client.send('echoHtml', { text: XSS })), { text: XSS });
  });
});

test('leaves the handlers of other libraries alone', () => {
  const guard = new RejectHtmlGuard(new Reflector());
  const context = { getType: () => 'rmq', getHandler: () => say, getClass: () => ChatGateway, switchToHttp: () => ({ getRequest: () => null }) };
  function say() {}
  assert.equal(guard.canActivate(context as any), true);
});
