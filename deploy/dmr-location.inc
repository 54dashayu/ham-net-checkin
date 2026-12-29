    location = /checkin/api/dmr-lookup {
        if ($request_method != POST) { return 405; }
        if ($http_origin != "https://fmo.bh1jss.net") { return 403; }
        limit_req zone=ham_dmr_lookup burst=12 nodelay;
        limit_req_status 429;
        client_max_body_size 512;
        access_log off;
        proxy_pass_request_headers off;
        proxy_set_header Content-Length $content_length;
        proxy_set_header Content-Type application/json;
        proxy_pass http://127.0.0.1:18789;
        proxy_read_timeout 5s;
    }
