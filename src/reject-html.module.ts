import { AsyncLocalStorage } from 'node:async_hooks';
import {
  BadRequestException,
  Injectable,
  Module,
  type CallHandler,
  type CanActivate,
  type ExecutionContext,
  type NestInterceptor,
  type PipeTransform,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, APP_PIPE, Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { ACCEPT_HTML, type AcceptHtmlMetadata } from './accept-html.decorator.js';
import { findHtml } from './detect-html.js';

type Source = 'body' | 'query' | 'params';

const getAccepted = (reflector: Reflector, context: ExecutionContext) =>
  reflector.getAllAndOverride<AcceptHtmlMetadata | undefined>(ACCEPT_HTML, [context.getHandler(), context.getClass()]);

/** The message to reply with, or undefined if there is no HTML where it is not accepted. */
function findProblem(source: Source, value: unknown, accepted: AcceptHtmlMetadata | undefined, label: string = source) {
  if (accepted === true) return undefined;
  const path = findHtml(value, accepted?.[source]);
  return path && `HTML is not allowed in ${[label, ...path].join('.')}`;
}

/**
 * The filters of gateways and microservices only pass on their own exceptions.
 * The error is an object, because a string is sent together with the message
 * that caused it, which would send the HTML back.
 */
function messageException(type: string, message: string): Error {
  const error = { status: 'error', message };
  try {
    if (type === 'ws') {
      const { WsException } = require('@nestjs/websockets');
      return new WsException(error);
    }
    const { RpcException } = require('@nestjs/microservices');
    return new RpcException(error);
  } catch {
    // Bundlers accept a missing optional package only inside of a try block.
    return new Error(message);
  }
}

/** Checks everything that is parsed before the guards run. */
@Injectable()
export class RejectHtmlGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext) {
    const accepted = getAccepted(this.reflector, context);
    if (accepted === true) return true;

    const type = context.getType<string>();
    if (type === 'ws' || type === 'rpc') {
      const data = type === 'ws' ? context.switchToWs().getData() : context.switchToRpc().getData();
      const problem = findProblem('body', data, accepted, 'message');
      if (problem) throw messageException(type, problem);
      return true;
    }

    // Handlers of other libraries have their own kinds of arguments.
    if (type !== 'http' && type !== 'graphql') return true;

    let problem: string | undefined;
    if (type === 'graphql') {
      // Resolvers are called with (root, args, context, info).
      problem = findProblem('body', context.getArgByIndex(1), accepted, 'args');
    } else {
      const { params, query, body } = context.switchToHttp().getRequest();
      problem =
        findProblem('params', params, accepted) ??
        findProblem('query', query, accepted) ??
        findProblem('body', body, accepted);
    }
    if (problem) throw new BadRequestException(problem);
    return true;
  }
}

/**
 * Upload interceptors fill in the body after the guards, so it is checked by a
 * pipe. A pipe does not know the route or the request, hence the store.
 */
const uploads = new AsyncLocalStorage<{ request: { body?: unknown }; accepted: AcceptHtmlMetadata; checked?: boolean }>();

@Injectable()
class UploadInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest();
    if (!/^\s*multipart\//i.test(request.headers?.['content-type'] ?? '')) return next.handle();
    const upload = { request, accepted: getAccepted(this.reflector, context) ?? {} };
    return new Observable(subscriber => uploads.run(upload, () => next.handle().subscribe(subscriber)));
  }
}

@Injectable()
class UploadPipe implements PipeTransform {
  transform(value: unknown) {
    const upload = uploads.getStore();
    if (upload && !upload.checked) {
      upload.checked = true;
      // The body and not the value, which an earlier pipe can have changed.
      const problem = findProblem('body', upload.request.body, upload.accepted);
      if (problem) throw new BadRequestException(problem);
    }
    return value;
  }
}

/** Import it once, in the root module, to reject HTML on every route. */
@Module({
  providers: [
    { provide: APP_GUARD, useClass: RejectHtmlGuard },
    { provide: APP_INTERCEPTOR, useClass: UploadInterceptor },
    { provide: APP_PIPE, useClass: UploadPipe },
  ],
})
export class RejectHtmlModule {}
